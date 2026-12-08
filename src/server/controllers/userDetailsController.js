import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import User from "../models/User.js";
import UserDetails from "../models/UserDetails.js";
import Product from "../models/Product.js";
import SetModel from "../models/Set.js";
import {
  uploadBufferToCloudinary,
  deleteFromCloudinary,
} from "../utils/cloudinaryUpload.js";
import { resolveMediaFolder } from "../media/config.js";
import { extractSingleAsset } from "../utils/uploadPayload.js";
import { isOptionalTrPhoneValid } from "../../utils/phone.js";

const INVALID_PHONE_MESSAGE = "Geçerli bir telefon numarası girin.";
import { isSafePublicId } from "../media/assetId.js";
import { shapeUser } from "../utils/userPresenter.js";
import {
  isValidAccountEmail,
  normalizeAccountEmail,
} from "../utils/accountEmail.js";
import {
  ACCOUNT_PASSWORD_BLOCK_MESSAGE,
  accountPasswordGuard,
} from "../rateLimiters.js";
import { invalidatePasswordResetTokens } from "../services/passwordResetService.js";
import { sendEmailChangedEmail } from "../services/mail/passwordReset.js";
import { logger } from "../utils/logger.js";
import { shapeProduct } from "../utils/productHelpers.js";
import {
  fetchActiveDiscounts,
  computeProductDiscountMap,
  mapDiscountsToSets,
  applyDiscount,
} from "../utils/discountHelpers.js";

// ------------------------------
// Helpers / Shapers
// ------------------------------
function shapeAddress(doc) {
  if (!doc) return null;
  return {
    id: doc._id?.toString?.() || String(doc._id),
    label: doc.label || "",
    fullName: doc.fullName || "",
    phone: doc.phone || "",
    country: doc.country || "",
    city: doc.city || "",
    district: doc.district || "",
    postalCode: doc.postalCode || "",
    addressLine: doc.addressLine || "",
    isDefault: !!doc.isDefault,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

function parseBooleanLike(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function shapeAvatar(avatar) {
  if (!avatar) return null;
  return {
    url: avatar.url,
    publicId: avatar.publicId,
    width: avatar.width,
    height: avatar.height,
    format: avatar.format,
  };
}

function setId(doc) {
  if (!doc) return null;
  return (
    doc._id?.toString?.() ||
    doc.id?.toString?.() ||
    (typeof doc === "string" ? doc : String(doc._id || doc.id || ""))
  );
}

function shapeSet(doc, { discount = null } = {}) {
  if (!doc) return null;

  const basePrice = Number(doc.price) || 0;
  const normalizedDiscount = discount
    ? {
        id: discount.id || discount._id?.toString?.() || String(discount._id),
        name: discount.name,
        percentage: Number(discount.percentage) || 0,
        description: discount.description || "",
      }
    : null;
  const { finalPrice } = applyDiscount(basePrice, normalizedDiscount);

  return {
    id: doc._id,
    name: doc.name,
    slug: doc.slug,
    description: doc.description,
    price: basePrice,
    finalPrice,
    discount: normalizedDiscount,
    hasDiscount: Boolean(normalizedDiscount) && finalPrice !== basePrice,
    show: doc.show,
    stock: doc.stock,
    images: doc.images,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function shapeUserDetails(details, userObj = null) {
  if (!details) return null;
  return {
    id: details._id?.toString?.() || String(details._id),
    user: userObj ? shapeUser(userObj) : shapeUser(details.user),
    avatar: shapeAvatar(details.avatar),
    gender: details.gender || "",
    birthDate: details.birthDate || null,
    addresses: Array.isArray(details.addresses)
      ? details.addresses.map(shapeAddress)
      : [],
    favorites: {
      products: (details.favoriteProducts || []).map(
        (id) => id?.toString?.() || String(id)
      ),
      sets: (details.favoriteSets || []).map(
        (id) => id?.toString?.() || String(id)
      ),
    },
    createdAt: details.createdAt || null,
    updatedAt: details.updatedAt || null,
  };
}

async function ensureDetails(userId) {
  let details = await UserDetails.findOne({ user: userId });
  if (!details) {
    details = await UserDetails.create({ user: userId });
  }
  return details;
}

// ------------------------------
// GET /api/user-details/me
// ------------------------------
export async function getMyDetails(req, res) {
  try {
    const userId = req.userId;
    const [user, details] = await Promise.all([
      User.findById(userId),
      ensureDetails(userId),
    ]);

    res.json({ details: shapeUserDetails(details, user) });
  } catch (error) {
    res
      .status(500)
      .json({ message: error.message || "Unable to fetch details" });
  }
}

// ------------------------------
// E-posta değişikliği: mevcut şifre zorunlu, adres normalize edilir ve
// başka bir hesapta kullanılmadığı doğrulanır.
// ------------------------------
const EMAIL_IN_USE_MESSAGE = "E-posta zaten kullanılıyor";

export async function resolveEmailChange(user, { email, currentPassword, ip = "" } = {}) {
  if (email === undefined || email === null) return {};
  const nextEmail = normalizeAccountEmail(String(email));
  if (!nextEmail || nextEmail === normalizeAccountEmail(user.email)) return {};

  if (!isValidAccountEmail(nextEmail)) {
    return { status: 400, error: { message: "Geçerli bir e-posta adresi girin." } };
  }
  if (!currentPassword) {
    return {
      status: 400,
      error: {
        message: "E-posta adresinizi değiştirmek için mevcut şifrenizi girin.",
        code: "CURRENT_PASSWORD_REQUIRED",
      },
    };
  }

  const accountKey = normalizeAccountEmail(user.email);
  const passwordAttempt = await accountPasswordGuard.begin(accountKey, ip);
  if (passwordAttempt.blocked) {
    return { status: 429, error: { message: ACCOUNT_PASSWORD_BLOCK_MESSAGE } };
  }
  const ok = await bcrypt.compare(String(currentPassword), user.passwordHash || "");
  if (!ok) {
    await accountPasswordGuard.hit(accountKey, ip, passwordAttempt);
    return {
      status: 400,
      error: { message: "Mevcut şifreniz hatalı.", code: "WRONG_PASSWORD" },
    };
  }

  const exists = await User.findOne({ email: nextEmail, _id: { $ne: user._id } })
    .select("_id")
    .lean();
  if (exists) return { status: 409, error: { message: EMAIL_IN_USE_MESSAGE } };

  return { email: nextEmail };
}

/**
 * After a successful e-mail change: reset links that went to the old address
 * stop working, and the old address is told about the change. Never throws
 * and never delays the response.
 */
export function notifyEmailChanged(user, previousEmail) {
  const run = async () => {
    await invalidatePasswordResetTokens(user._id);
    const result = await sendEmailChangedEmail({
      user,
      previousEmail,
      newEmail: user.email,
    });
    if (result && result.ok === false && !result.skipped) {
      logger.warn({ context: "email-change", error: result.error }, "Security e-mail not sent");
    }
  };
  return run().catch((error) => {
    logger.error(
      { context: "email-change", err: error?.message || String(error) },
      "Security e-mail failed"
    );
  });
}

// ------------------------------
// PUT /api/user-details/me
// (Kullanıcı temel bilgileri + demografik)
// ------------------------------
export async function updateMyDetails(req, res) {
  try {
    const userId = req.userId;
    const {
      firstName,
      lastName,
      phone,
      email,
      gender,
      birthDate,
      maintenanceAnnouncementsEnabled,
    } = req.body;

    if (phone !== undefined && !isOptionalTrPhoneValid(phone)) {
      return res.status(400).json({ message: INVALID_PHONE_MESSAGE });
    }

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "Kullanıcı bulunamadı" });

    const emailChange = await resolveEmailChange(user, {
      email,
      currentPassword: req.body?.currentPassword,
      ip: req.ip,
    });
    if (emailChange.error) {
      return res.status(emailChange.status).json(emailChange.error);
    }
    const previousEmail = user.email;
    if (emailChange.email) user.email = emailChange.email;

    if (firstName !== undefined) {
      const v = String(firstName).trim();
      if (!v)
        return res.status(400).json({ message: "Ad boş olamaz" });
      user.firstName = v;
    }
    if (lastName !== undefined) {
      const v = String(lastName).trim();
      if (!v)
        return res.status(400).json({ message: "Soyad boş olamaz" });
      user.lastName = v;
    }
    if (phone !== undefined) user.phone = String(phone).trim();
    if (maintenanceAnnouncementsEnabled !== undefined) {
      user.maintenanceAnnouncementsEnabled = parseBooleanLike(
        maintenanceAnnouncementsEnabled,
        true
      );
    }

    try {
      await user.save();
    } catch (error) {
      if (error?.code === 11000) {
        return res.status(409).json({ message: EMAIL_IN_USE_MESSAGE });
      }
      throw error;
    }
    if (emailChange.email) notifyEmailChanged(user, previousEmail);

    const details = await ensureDetails(userId);
    if (gender !== undefined) {
      const allowed = ["male", "female", "other", ""];
      const g = String(gender).toLowerCase();
      if (!allowed.includes(g)) {
        return res.status(400).json({ message: "Geçersiz cinsiyet" });
      }
      details.gender = g;
    }
    if (birthDate !== undefined) {
      details.birthDate = birthDate ? new Date(birthDate) : null;
    }
    await details.save();

    res.json({ details: shapeUserDetails(details, user) });
  } catch (error) {
    res
      .status(500)
      .json({ message: error.message || "Unable to update details" });
  }
}

// ------------------------------
// PATCH /api/user-details/me/avatar
// Field: avatar (file)
// ------------------------------
const AVATAR_FOLDER = "avatars";

// The old avatar is only removed when its id is a valid avatars/ id and no
// other user references it: a tampered direct payload must never delete
// another user's file or anything outside the avatars folder.
async function canDeletePreviousAvatar(publicId, ownerDetailsId) {
  if (!isSafePublicId(publicId, { folder: AVATAR_FOLDER })) return false;
  const sharedWithOthers = await UserDetails.exists({
    _id: { $ne: ownerDetailsId },
    "avatar.publicId": publicId,
  });
  return !sharedWithOthers;
}

export async function uploadAvatar(req, res) {
  try {
    const userId = req.userId;
    const details = await ensureDetails(userId);

    const directAvatar = req.file?.buffer
      ? null
      : extractSingleAsset(req.body?.avatar, { folder: AVATAR_FOLDER });
    if (!req.file?.buffer && !directAvatar) {
      return res.status(400).json({ message: "Dosya yüklenmedi" });
    }

    const previousPublicId = details.avatar?.publicId || "";

    if (directAvatar) {
      details.avatar = {
        url: directAvatar.url,
        publicId: directAvatar.publicId,
        width: directAvatar.width,
        height: directAvatar.height,
        format: directAvatar.format,
      };
    } else {
      const result = await uploadBufferToCloudinary(req.file.buffer, {
        folder: resolveMediaFolder(AVATAR_FOLDER),
      });
      details.avatar = {
        url: result.secure_url,
        publicId: result.public_id,
        width: result.width,
        height: result.height,
        format: result.format,
      };
    }

    await details.save();

    // Eski avatar yalnızca yeni avatar kaydedildikten sonra ve güvenliyse silinir.
    if (previousPublicId && previousPublicId !== details.avatar?.publicId) {
      try {
        if (await canDeletePreviousAvatar(previousPublicId, details._id)) {
          await deleteFromCloudinary(previousPublicId);
        }
      } catch {}
    }
    res.json({ avatar: shapeAvatar(details.avatar) });
  } catch (error) {
    res
      .status(500)
      .json({ message: error.message || "Unable to upload avatar" });
  }
}

// ------------------------------
// Adresler
// ------------------------------

// POST /api/user-details/addresses
export async function createAddress(req, res) {
  try {
    const userId = req.userId;
    const details = await ensureDetails(userId);

    const {
      label = "",
      fullName = "",
      phone = "",
      country = "",
      city = "",
      district = "",
      postalCode = "",
      addressLine = "",
      isDefault = false,
    } = req.body || {};

    if (!isOptionalTrPhoneValid(phone)) {
      return res.status(400).json({ message: INVALID_PHONE_MESSAGE });
    }

    const newAddress = {
      label: String(label),
      fullName: String(fullName),
      phone: String(phone),
      country: String(country),
      city: String(city),
      district: String(district),
      postalCode: String(postalCode),
      addressLine: String(addressLine),
      isDefault: !!isDefault,
    };

    // Yeni adres default ise diğerlerini default=false yap
    if (newAddress.isDefault) {
      details.addresses = (details.addresses || []).map((a) => ({
        ...(a.toObject?.() || a),
        isDefault: false,
      }));
    }

    details.addresses.push(newAddress);
    await details.save();

    const created = details.addresses[details.addresses.length - 1];
    res.status(201).json({ address: shapeAddress(created) });
  } catch (error) {
    res.status(500).json({ message: error.message || "Unable to add address" });
  }
}

// PUT /api/user-details/addresses/:addressId
export async function updateAddress(req, res) {
  try {
    const userId = req.userId;
    const { addressId } = req.params;
    const details = await ensureDetails(userId);

    const addr = details.addresses.id(addressId);
    if (!addr) return res.status(404).json({ message: "Adres bulunamadı" });

    const {
      label,
      fullName,
      phone,
      country,
      city,
      district,
      postalCode,
      addressLine,
      isDefault,
    } = req.body || {};

    if (phone !== undefined && !isOptionalTrPhoneValid(phone)) {
      return res.status(400).json({ message: INVALID_PHONE_MESSAGE });
    }

    if (label !== undefined) addr.label = String(label);
    if (fullName !== undefined) addr.fullName = String(fullName);
    if (phone !== undefined) addr.phone = String(phone);
    if (country !== undefined) addr.country = String(country);
    if (city !== undefined) addr.city = String(city);
    if (district !== undefined) addr.district = String(district);
    if (postalCode !== undefined) addr.postalCode = String(postalCode);
    if (addressLine !== undefined) addr.addressLine = String(addressLine);

    if (isDefault !== undefined) {
      const makeDefault = !!isDefault;
      if (makeDefault) {
        details.addresses = (details.addresses || []).map((a) => ({
          ...(a.toObject?.() || a),
          isDefault: a._id?.toString?.() === addressId,
        }));
      } else {
        addr.isDefault = false;
      }
    }

    await details.save();
    res.json({ address: shapeAddress(addr) });
  } catch (error) {
    res
      .status(500)
      .json({ message: error.message || "Unable to update address" });
  }
}

// DELETE /api/user-details/addresses/:addressId
export async function deleteAddress(req, res) {
  try {
    const userId = req.userId;
    const { addressId } = req.params;
    const details = await ensureDetails(userId);

    const addr = details.addresses.id(addressId);
    if (!addr) return res.status(404).json({ message: "Adres bulunamadı" });

    addr.deleteOne();
    await details.save();

    res.json({ ok: true });
  } catch (error) {
    res
      .status(500)
      .json({ message: error.message || "Unable to delete address" });
  }
}

// ------------------------------
// Favoriler
// ------------------------------

// GET /api/user-details/favorites
export async function getFavorites(req, res) {
  try {
    const userId = req.userId;
    const details = await ensureDetails(userId);

    const [products, sets] = await Promise.all([
      Product.find({ _id: { $in: details.favoriteProducts || [] } })
        .populate("category")
        .lean(),
      SetModel.find({ _id: { $in: details.favoriteSets || [] } }).lean(),
    ]);

    const activeDiscounts = await fetchActiveDiscounts();
    const productDiscountMap = activeDiscounts.length
      ? computeProductDiscountMap(activeDiscounts, products)
      : new Map();
    const setDiscountMap = activeDiscounts.length
      ? mapDiscountsToSets(
          activeDiscounts,
          sets.map((set) => setId(set) || "")
        )
      : new Map();

    res.json({
      favorites: {
        products: products.map((product) => {
          const id = product?._id?.toString?.() || "";
          return shapeProduct(product, {
            discount: id ? productDiscountMap.get(id) || null : null,
          });
        }),
        sets: sets.map((set) => {
          const id = setId(set) || "";
          return shapeSet(set, { discount: setDiscountMap.get(id) || null });
        }),
      },
    });
  } catch (error) {
    res
      .status(500)
      .json({ message: error.message || "Unable to fetch favorites" });
  }
}

// POST /api/user-details/favorites/toggle
// Body: { type: "product" | "set", id: "<ObjectId>" }
export async function toggleFavorite(req, res) {
  try {
    const userId = req.userId;
    const { type, id } = req.body || {};

    if (!["product", "set"].includes(String(type))) {
      return res.status(400).json({ message: "Geçersiz favori türü" });
    }
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Geçersiz id" });
    }

    const details = await ensureDetails(userId);

    if (type === "product") {
      // opsiyonel: ürün var mı kontrolü
      const exists = await Product.exists({ _id: id });
      if (!exists)
        return res.status(404).json({ message: "Ürün bulunamadı" });

      const idx = details.favoriteProducts.findIndex(
        (x) => String(x) === String(id)
      );
      if (idx >= 0) details.favoriteProducts.splice(idx, 1);
      else details.favoriteProducts.push(id);
    } else {
      const exists = await SetModel.exists({ _id: id });
      if (!exists) return res.status(404).json({ message: "Set bulunamadı" });

      const idx = details.favoriteSets.findIndex(
        (x) => String(x) === String(id)
      );
      if (idx >= 0) details.favoriteSets.splice(idx, 1);
      else details.favoriteSets.push(id);
    }

    await details.save();
    res.json({
      ok: true,
      favorites: {
        productCount: details.favoriteProducts.length,
        setCount: details.favoriteSets.length,
      },
    });
  } catch (error) {
    res
      .status(500)
      .json({ message: error.message || "Unable to toggle favorite" });
  }
}

// Response shapes for coupons: the admin view (with usage stats) and the
// customer "my coupons" view (availability + resolved target items).
import mongoose from "mongoose";
import Product from "../../models/Product.js";
import ProductSet from "../../models/Set.js";
import Category from "../../models/Category.js";
import { isCouponActiveNow } from "../../utils/couponEngine.js";

export function buildCouponStats(coupons = [], assignmentAgg = [], redemptionAgg = []) {
  const assignmentMap = new Map();
  for (const row of assignmentAgg) {
    assignmentMap.set(String(row._id), {
      total: Number(row.total || 0),
      used: Number(row.used || 0),
    });
  }

  const redemptionMap = new Map();
  for (const row of redemptionAgg) {
    redemptionMap.set(String(row._id), Number(row.users || 0));
  }

  return coupons.map((coupon) => {
    const id = coupon._id?.toString?.() || String(coupon._id || "");
    const assignment = assignmentMap.get(id) || { total: 0, used: 0 };
    const redeemedUsers = redemptionMap.get(id) || 0;
    return shapeCoupon(coupon, {
      assignmentTotal: assignment.total,
      assignmentUsed: assignment.used,
      redeemedUsers,
    });
  });
}

function normalizeTargetsForView(coupon) {
  const rawTargets =
    coupon?.targets && typeof coupon.targets === "object" ? coupon.targets : {};
  const normalizeIdList = (list = []) =>
    Array.from(
      new Set(
        (Array.isArray(list) ? list : [])
          .map((id) => id?.toString?.() || String(id || ""))
          .map((id) => id.trim())
          .filter(Boolean)
      )
    );

  return {
    products: normalizeIdList(rawTargets.products),
    sets: normalizeIdList(rawTargets.sets),
    categories: normalizeIdList(rawTargets.categories),
  };
}

function hasTargetScope(targets) {
  return Boolean(
    (targets?.products?.length || 0) +
      (targets?.sets?.length || 0) +
      (targets?.categories?.length || 0)
  );
}

function pickDisplayName(doc, fallback = "İsimsiz") {
  if (!doc) return fallback;
  const trName = doc.translations?.tr?.name;
  if (typeof trName === "string" && trName.trim()) return trName.trim();
  if (typeof doc.name === "string" && doc.name.trim()) return doc.name.trim();
  return fallback;
}

export async function buildCouponTargetCatalog(coupons = []) {
  const targetCoupons = Array.isArray(coupons) ? coupons : [];
  const productIds = new Set();
  const setIds = new Set();
  const categoryIds = new Set();

  for (const coupon of targetCoupons) {
    const targets = normalizeTargetsForView(coupon);
    for (const id of targets.products) {
      if (mongoose.Types.ObjectId.isValid(id)) productIds.add(id);
    }
    for (const id of targets.sets) {
      if (mongoose.Types.ObjectId.isValid(id)) setIds.add(id);
    }
    for (const id of targets.categories) {
      if (mongoose.Types.ObjectId.isValid(id)) categoryIds.add(id);
    }
  }

  const [products, sets, categories] = await Promise.all([
    productIds.size
      ? Product.find(
          { _id: { $in: Array.from(productIds) } },
          { name: 1, slug: 1, translations: 1, images: 1, price: 1 }
        ).lean()
      : [],
    setIds.size
      ? ProductSet.find({ _id: { $in: Array.from(setIds) } }, {
          name: 1,
          slug: 1,
          translations: 1,
          images: 1,
          price: 1,
        }).lean()
      : [],
    categoryIds.size
      ? Category.find(
          { _id: { $in: Array.from(categoryIds) } },
          { name: 1, slug: 1, translations: 1 }
        ).lean()
      : [],
  ]);

  const productMap = new Map();
  for (const product of products) {
    productMap.set(String(product._id), {
      id: String(product._id),
      name: pickDisplayName(product, "Ürün"),
      slug: product.slug || null,
      image: product.images?.[0]?.url
        ? { url: product.images[0].url }
        : null,
      price: Number(product.price || 0),
      type: "product",
    });
  }

  const setMap = new Map();
  for (const setDoc of sets) {
    setMap.set(String(setDoc._id), {
      id: String(setDoc._id),
      name: pickDisplayName(setDoc, "Set"),
      slug: setDoc.slug || null,
      image: setDoc.images?.[0]?.url
        ? { url: setDoc.images[0].url }
        : null,
      price: Number(setDoc.price || 0),
      type: "set",
    });
  }

  const categoryMap = new Map();
  for (const category of categories) {
    categoryMap.set(String(category._id), {
      id: String(category._id),
      name: pickDisplayName(category, "Kategori"),
      slug: category.slug || null,
      type: "category",
    });
  }

  return {
    products: productMap,
    sets: setMap,
    categories: categoryMap,
  };
}

export function computeCouponAvailability({
  coupon,
  assignment = null,
  userUses = 0,
  now = new Date(),
}) {
  if (!coupon) {
    return {
      canUse: false,
      status: "invalid",
      reason: "invalid",
    };
  }

  if (!coupon.active || (assignment && assignment.active === false)) {
    return {
      canUse: false,
      status: "inactive",
      reason: "inactive",
    };
  }

  if (coupon.startsAt && new Date(coupon.startsAt).getTime() > now.getTime()) {
    return {
      canUse: false,
      status: "upcoming",
      reason: "upcoming",
    };
  }

  if (coupon.endsAt && new Date(coupon.endsAt).getTime() < now.getTime()) {
    return {
      canUse: false,
      status: "expired",
      reason: "expired",
    };
  }

  const perUserLimit = Math.max(1, Number(coupon.maxUsesPerUser || 1));
  if (Number(userUses || 0) >= perUserLimit) {
    return {
      canUse: false,
      status: "used_up",
      reason: "perUserLimit",
    };
  }

  const maxTotalUses = Number(coupon.maxTotalUses || 0);
  if (maxTotalUses > 0 && Number(coupon.totalUses || 0) >= maxTotalUses) {
    return {
      canUse: false,
      status: "total_limit",
      reason: "totalLimit",
    };
  }

  return {
    canUse: isCouponActiveNow(coupon, now),
    status: "active",
    reason: null,
  };
}

export function shapeUserCoupon({
  coupon,
  userUses = 0,
  assignment = null,
  now = new Date(),
  targetCatalog = null,
}) {
  if (!coupon) return null;
  const perUserLimit = Math.max(1, Number(coupon.maxUsesPerUser || 1));
  const maxTotalUses =
    coupon.maxTotalUses === null || coupon.maxTotalUses === undefined
      ? null
      : Number(coupon.maxTotalUses || 0);
  const availability = computeCouponAvailability({
    coupon,
    assignment,
    userUses,
    now,
  });
  const targets = normalizeTargetsForView(coupon);
  const scoped = hasTargetScope(targets);
  const targetItems = {
    products: targets.products
      .map((id) => targetCatalog?.products?.get(id) || null)
      .filter(Boolean),
    sets: targets.sets
      .map((id) => targetCatalog?.sets?.get(id) || null)
      .filter(Boolean),
    categories: targets.categories
      .map((id) => targetCatalog?.categories?.get(id) || null)
      .filter(Boolean),
  };

  return {
    id: `${coupon._id?.toString?.() || coupon.id}:${assignment ? "personal" : "public"}`,
    couponId: coupon._id?.toString?.() || coupon.id,
    code: assignment?.code || coupon.code || null,
    template: coupon.template || "manual",
    audience: coupon.audience || (assignment ? "personal" : "public"),
    description: coupon.description || "",
    percentage: Number(coupon.percentage || 0),
    minSubtotal: Number(coupon.minSubtotal || 0),
    startsAt: coupon.startsAt || null,
    endsAt: coupon.endsAt || null,
    active: Boolean(coupon.active) && (assignment ? assignment.active !== false : true),
    maxUsesPerUser: perUserLimit,
    userUses: Number(userUses || 0),
    userRemainingUses: Math.max(0, perUserLimit - Number(userUses || 0)),
    maxTotalUses,
    totalUses: Number(coupon.totalUses || 0),
    targetScope: scoped ? "targeted" : "all",
    targets,
    targetItems,
    assignment: assignment
      ? {
          id: assignment._id?.toString?.() || null,
          source: assignment.source || "template_auto",
          assignedAt: assignment.createdAt || null,
          uses: Number(assignment.uses || 0),
          lastUsedAt: assignment.lastUsedAt || null,
          active: assignment.active !== false,
        }
      : null,
    canUse: availability.canUse,
    status: availability.status,
    reason: availability.reason,
  };
}

export function shapeCoupon(doc, stats = {}) {
  if (!doc) return null;
  const plain = typeof doc.toObject === "function" ? doc.toObject() : doc;
  const isPersonal = plain.audience === "personal";
  return {
    id: plain._id?.toString?.() || plain.id,
    code: isPersonal ? null : plain.code || null,
    template: plain.template || "manual",
    audience: plain.audience || "public",
    assignmentMode: plain.assignmentMode || "everyone",
    autoAssignNewUsers: Boolean(plain.autoAssignNewUsers),
    manualUsers: Array.isArray(plain.manualUsers)
      ? plain.manualUsers.map((id) => id?.toString?.() || String(id))
      : [],
    description: plain.description || "",
    percentage: Number(plain.percentage || 0),
    minSubtotal: Number(plain.minSubtotal || 0),
    maxTotalUses:
      plain.maxTotalUses === null || plain.maxTotalUses === undefined
        ? null
        : Number(plain.maxTotalUses || 0),
    maxUsesPerUser: Number(plain.maxUsesPerUser || 1),
    totalUses: Number(plain.totalUses || 0),
    firstPurchaseOnly: Boolean(plain.firstPurchaseOnly),
    winbackDays:
      plain.winbackDays === null || plain.winbackDays === undefined
        ? null
        : Number(plain.winbackDays || 0),
    targets: {
      products: (plain.targets?.products || []).map((id) => String(id)),
      sets: (plain.targets?.sets || []).map((id) => String(id)),
      categories: (plain.targets?.categories || []).map((id) => String(id)),
    },
    active: Boolean(plain.active),
    startsAt: plain.startsAt || null,
    endsAt: plain.endsAt || null,
    assignmentStats: {
      total: Number(stats.assignmentTotal || 0),
      used: Number(stats.assignmentUsed || 0),
    },
    redemptionStats: {
      users: Number(stats.redeemedUsers || 0),
    },
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
  };
}

const USER_COUPON_STATUS_PRIORITY = {
  active: 0,
  upcoming: 1,
  used_up: 2,
  total_limit: 3,
  expired: 4,
  inactive: 5,
  invalid: 6,
};

// Usable coupons first, then by status; newest start/end date first within a status.
export function sortUserCoupons(coupons = []) {
  const priority = USER_COUPON_STATUS_PRIORITY;
  return coupons.sort((a, b) => {
    const pa = priority[a.status] ?? 99;
    const pb = priority[b.status] ?? 99;
    if (pa !== pb) return pa - pb;

    const aDate = new Date(a.startsAt || a.endsAt || 0).getTime();
    const bDate = new Date(b.startsAt || b.endsAt || 0).getTime();
    return bDate - aDate;
  });
}

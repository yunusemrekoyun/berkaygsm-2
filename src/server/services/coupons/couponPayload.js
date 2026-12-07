// Admin coupon form input: field parsers and the template rules that turn a
// request body (plus the stored coupon on update) into a Coupon document.
import mongoose from "mongoose";
import {
  COUPON_TEMPLATES,
  isValidManualCouponCode,
  normalizeCouponCodeInput,
  parseIstanbulDateInput,
  validateDateRange,
} from "../../utils/couponEngine.js";

const AUDIENCE_VALUES = ["public", "personal"];
const ASSIGNMENT_VALUES = ["everyone", "manual"];

export function parseBooleanInput(value, field = "active") {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "off"].includes(normalized)) return false;
  }
  throw new Error(`${field} alanı true/false olmalı`);
}

function parseEnumInput(value, allowed, field) {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  if (!allowed.includes(normalized)) {
    throw new Error(`${field} alanı geçersiz`);
  }
  return normalized;
}

function parseRequiredPercent(value, fallback) {
  const next = value !== undefined ? value : fallback;
  const parsed = Number(next);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100) {
    throw new Error("Yüzde 1-100 arasında olmalı");
  }
  return Math.round(parsed * 100) / 100;
}

function parseMinSubtotal(value, fallback = 0) {
  const next = value !== undefined ? value : fallback;
  const parsed = Number(next ?? 0);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error("Minimum sepet tutarı 0 veya daha büyük olmalı");
  }
  return Math.round(parsed * 100) / 100;
}

function parseNullablePositiveInt(value, field, { min = 1 } = {}) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new Error(`${field} alanı en az ${min} olmalı`);
  }
  return Math.floor(parsed);
}

function parseCodeInput(value, fallback = undefined) {
  if (value === undefined) return fallback;
  const code = normalizeCouponCodeInput(value);
  return code || undefined;
}

export function parseTargetIds(raw, field) {
  const source = Array.isArray(raw) ? raw : [];
  const deduped = Array.from(
    new Set(
      source
        .map((id) => id?.toString?.() || String(id || ""))
        .map((id) => id.trim())
        .filter(Boolean)
    )
  );
  const invalid = deduped.find((id) => !mongoose.Types.ObjectId.isValid(id));
  if (invalid) {
    throw new Error(`${field} içinde geçersiz id var`);
  }
  return deduped;
}

function parseManualUsers(raw, fallback = []) {
  if (raw === undefined) return parseTargetIds(fallback, "manualUsers");
  return parseTargetIds(raw, "manualUsers");
}

function parseTargets(rawTargets = {}, fallback = {}) {
  const source = rawTargets && typeof rawTargets === "object" ? rawTargets : {};
  const base = fallback && typeof fallback === "object" ? fallback : {};
  return {
    products: parseTargetIds(
      source.products !== undefined ? source.products : base.products || [],
      "targets.products"
    ),
    sets: parseTargetIds(
      source.sets !== undefined ? source.sets : base.sets || [],
      "targets.sets"
    ),
    categories: parseTargetIds(
      source.categories !== undefined
        ? source.categories
        : base.categories || [],
      "targets.categories"
    ),
  };
}

export function buildCouponPayload(input = {}, existing = null) {
  const template = parseEnumInput(
    input.template !== undefined
      ? input.template
      : existing?.template || "manual",
    COUPON_TEMPLATES,
    "template"
  );

  let audience = parseEnumInput(
    input.audience !== undefined
      ? input.audience
      : existing?.audience || "public",
    AUDIENCE_VALUES,
    "audience"
  );

  const description =
    input.description !== undefined
      ? String(input.description || "").trim()
      : existing?.description || "";

  const percentage = parseRequiredPercent(input.percentage, existing?.percentage);
  const minSubtotal = parseMinSubtotal(input.minSubtotal, existing?.minSubtotal || 0);
  const active =
    parseBooleanInput(input.active, "active") ??
    (existing?.active !== undefined ? Boolean(existing.active) : true);

  const startsAt =
    input.startsAt !== undefined
      ? parseIstanbulDateInput(input.startsAt, "startsAt")
      : existing?.startsAt ?? null;
  const endsAt =
    input.endsAt !== undefined
      ? parseIstanbulDateInput(input.endsAt, "endsAt")
      : existing?.endsAt ?? null;
  validateDateRange(startsAt, endsAt);

  const parsedMaxTotalUses = parseNullablePositiveInt(
    input.maxTotalUses,
    "maxTotalUses"
  );
  const maxTotalUses =
    parsedMaxTotalUses === undefined
      ? existing?.maxTotalUses ?? null
      : parsedMaxTotalUses;
  const maxUsesPerUser = 1;

  let firstPurchaseOnly =
    parseBooleanInput(input.firstPurchaseOnly, "firstPurchaseOnly") ??
    (existing?.firstPurchaseOnly ?? false);
  const parsedWinbackDays = parseNullablePositiveInt(
    input.winbackDays,
    "winbackDays"
  );
  let winbackDays =
    parsedWinbackDays === undefined
      ? existing?.winbackDays ?? null
      : parsedWinbackDays;

  let assignmentMode = parseEnumInput(
    input.assignmentMode !== undefined
      ? input.assignmentMode
      : existing?.assignmentMode || "everyone",
    ASSIGNMENT_VALUES,
    "assignmentMode"
  );
  let manualUsers = parseManualUsers(input.manualUsers, existing?.manualUsers || []);
  const targets = parseTargets(input.targets, existing?.targets || {});

  let autoAssignNewUsers =
    parseBooleanInput(input.autoAssignNewUsers, "autoAssignNewUsers") ??
    (existing?.autoAssignNewUsers ?? false);

  let code = parseCodeInput(input.code, existing?.code ?? undefined);

  if (template === "first_purchase") {
    audience = "personal";
    assignmentMode = "everyone";
    autoAssignNewUsers = true;
    firstPurchaseOnly = true;
    winbackDays = null;
    manualUsers = [];
    code = undefined;
  }

  if (template === "winback") {
    audience = "personal";
    autoAssignNewUsers = false;
    if (!winbackDays || winbackDays < 1) {
      throw new Error("Geri kazanım kuponu için winbackDays zorunlu");
    }
  }

  if (template === "category_specific" && !targets.categories.length) {
    throw new Error("Kategori özel kupon için en az bir kategori seçmelisiniz");
  }

  if (audience === "public") {
    assignmentMode = "everyone";
    autoAssignNewUsers = false;
    manualUsers = [];
    firstPurchaseOnly = Boolean(firstPurchaseOnly && template === "first_purchase");
    winbackDays = template === "winback" ? winbackDays : null;

    if (!code) {
      throw new Error("Kupon kodu gerekli");
    }
    if (!isValidManualCouponCode(code)) {
      throw new Error(
        "Kupon kodu yalnızca A-Z ve 2-9 karakterlerinden oluşmalı"
      );
    }
  } else {
    code = undefined;
    if (assignmentMode === "manual" && !manualUsers.length) {
      throw new Error("Manuel atama için en az bir kullanıcı seçmelisiniz");
    }
    if (template !== "winback") {
      autoAssignNewUsers = assignmentMode === "everyone";
    }
  }

  return {
    document: {
      code,
      template,
      audience,
      assignmentMode,
      autoAssignNewUsers,
      manualUsers,
      description,
      percentage,
      minSubtotal,
      maxTotalUses,
      maxUsesPerUser,
      firstPurchaseOnly,
      winbackDays,
      targets,
      active,
      startsAt,
      endsAt,
    },
    meta: {
      assignmentMode,
      manualUsers,
    },
  };
}

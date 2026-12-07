// Personal coupon assignment: who a coupon is issued to (everyone, a manual
// list, win-back filtered) and the first-purchase auto assignment.
import mongoose from "mongoose";
import Coupon from "../../models/Coupon.js";
import User from "../../models/User.js";
import Order from "../../models/Order.js";
import {
  isCouponActiveNow,
  issueCouponAssignments,
} from "../../utils/couponEngine.js";
import { parseTargetIds } from "./couponPayload.js";

export const SUCCESS_ORDER_STATUSES = ["paid", "shipped", "completed"];

async function resolveBaseUsersForCoupon(coupon, manualUserIds = []) {
  if (!coupon || coupon.audience !== "personal") return [];

  if (coupon.template === "first_purchase") {
    // İlk alışveriş kuponu sadece yeni kayıt anında atanır.
    return [];
  }

  if (coupon.assignmentMode === "manual") {
    return parseTargetIds(manualUserIds, "manualUsers");
  }

  const users = await User.find(
    { role: "user", isDeleted: { $ne: true } },
    { _id: 1 }
  ).lean();
  return users.map((user) => String(user._id));
}

async function applyWinbackFilter(userIds = [], winbackDays = null) {
  const days = Number(winbackDays || 0);
  if (!days || !Array.isArray(userIds) || userIds.length === 0) {
    return userIds;
  }

  const validObjectIds = userIds
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  if (!validObjectIds.length) return [];

  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const aggregate = await Order.aggregate([
    {
      $match: {
        user: { $in: validObjectIds },
        status: { $in: SUCCESS_ORDER_STATUSES },
      },
    },
    { $group: { _id: "$user", lastOrderAt: { $max: "$createdAt" } } },
    { $match: { lastOrderAt: { $lte: cutoff } } },
    { $project: { _id: 1 } },
  ]);

  const eligibleSet = new Set(aggregate.map((entry) => String(entry._id)));
  return userIds.filter((id) => eligibleSet.has(String(id)));
}

export async function syncCouponAssignments(coupon, manualUserIds = [], assignedBy = null) {
  if (!coupon || coupon.audience !== "personal") {
    return { total: 0, created: 0, existing: 0, eligible: 0 };
  }

  const baseUserIds = await resolveBaseUsersForCoupon(coupon, manualUserIds);
  const eligibleUserIds =
    coupon.template === "winback"
      ? await applyWinbackFilter(baseUserIds, coupon.winbackDays)
      : baseUserIds;

  if (!eligibleUserIds.length) {
    return {
      total: baseUserIds.length,
      created: 0,
      existing: 0,
      eligible: 0,
    };
  }

  const result = await issueCouponAssignments({
    coupon,
    userIds: eligibleUserIds,
    assignedBy,
    source: coupon.assignmentMode === "manual" ? "template_manual" : "template_auto",
  });

  return { ...result, eligible: eligibleUserIds.length };
}

// İlk alışveriş kuponu aktifse ve kullanıcı daha önce başarılı sipariş vermediyse,
// kupon "Kuponlarım" ekranına ilk girişte otomatik atanır.
export async function assignFirstPurchaseCouponsIfEligible(userId, now) {
  const hasSuccessfulOrder = await Order.exists({
    user: userId,
    status: { $in: SUCCESS_ORDER_STATUSES },
  });
  if (!hasSuccessfulOrder) {
    const firstPurchaseCoupons = await Coupon.find({
      template: "first_purchase",
      audience: "personal",
      assignmentMode: "everyone",
      active: true,
    });
    for (const coupon of firstPurchaseCoupons) {
      if (!isCouponActiveNow(coupon, now)) continue;
      await issueCouponAssignments({
        coupon,
        userIds: [userId],
        assignedBy: null,
        source: "template_auto",
      });
    }
  }
}

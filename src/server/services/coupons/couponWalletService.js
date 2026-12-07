// Customer "Kuponlarım" list: personal assignments plus active public coupons,
// each with the user's own usage and availability.
import mongoose from "mongoose";
import Coupon from "../../models/Coupon.js";
import CouponAssignment from "../../models/CouponAssignment.js";
import CouponRedemption from "../../models/CouponRedemption.js";
import { assignFirstPurchaseCouponsIfEligible } from "./couponAssignmentService.js";
import {
  buildCouponTargetCatalog,
  shapeUserCoupon,
  sortUserCoupons,
} from "./couponView.js";

/** Shaped, sorted coupons for a signed-in user (userId must be a valid id). */
export async function listUserCoupons(userId) {
  const now = new Date();

  await assignFirstPurchaseCouponsIfEligible(userId, now);

  const [assignmentsRaw, publicCouponsRaw] = await Promise.all([
    CouponAssignment.find({ user: userId })
      .populate("coupon")
      .sort({ createdAt: -1 })
      .lean(),
    Coupon.find({ audience: "public", active: true }).sort({ createdAt: -1 }).lean(),
  ]);
  const targetCatalog = await buildCouponTargetCatalog([
    ...assignmentsRaw.map((row) => row?.coupon).filter(Boolean),
    ...publicCouponsRaw,
  ]);

  const assignments = assignmentsRaw.filter((row) => row?.coupon);
  const personalCouponIds = assignments.map((row) => row.coupon?._id).filter(Boolean);
  const publicCouponIds = publicCouponsRaw.map((coupon) => coupon?._id).filter(Boolean);
  const couponIds = Array.from(
    new Set([...personalCouponIds, ...publicCouponIds].map((id) => String(id)))
  )
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const redemptionRows = couponIds.length
    ? await CouponRedemption.find(
        { user: userId, coupon: { $in: couponIds } },
        { coupon: 1, uses: 1 }
      ).lean()
    : [];
  const redemptionMap = new Map(
    redemptionRows.map((row) => [String(row.coupon), Number(row.uses || 0)])
  );

  const personalItems = assignments
    .map((assignment) => {
      const coupon = assignment.coupon;
      const userUses = Math.max(
        Number(assignment.uses || 0),
        Number(redemptionMap.get(String(coupon._id)) || 0)
      );
      return shapeUserCoupon({
        coupon,
        userUses,
        assignment,
        now,
        targetCatalog,
      });
    })
    .filter(Boolean);

  const personalIdSet = new Set(personalItems.map((item) => String(item.couponId)));
  const publicItems = publicCouponsRaw
    .filter((coupon) => !personalIdSet.has(String(coupon._id)))
    .map((coupon) =>
      shapeUserCoupon({
        coupon,
        userUses: Number(redemptionMap.get(String(coupon._id)) || 0),
        assignment: null,
        now,
        targetCatalog,
      })
    )
    .filter(Boolean);

  return sortUserCoupons([...personalItems, ...publicItems]);
}

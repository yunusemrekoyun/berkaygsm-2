// Admin coupon CRUD: list with usage stats, create/update (with personal
// assignment sync) and delete with its assignment/redemption history.
import Coupon from "../../models/Coupon.js";
import CouponAssignment from "../../models/CouponAssignment.js";
import CouponRedemption from "../../models/CouponRedemption.js";
import { buildCouponPayload, parseBooleanInput } from "./couponPayload.js";
import { syncCouponAssignments } from "./couponAssignmentService.js";
import { buildCouponStats, shapeCoupon } from "./couponView.js";

// Keeps exactly one unique, partial (string codes only) index on `code`, so
// personal coupons without a code never collide.
async function ensureCouponCodeIndex() {
  const indexes = await Coupon.collection.indexes();
  const codeIndexes = indexes.filter(
    (index) =>
      index?.key &&
      Object.keys(index.key).length === 1 &&
      Number(index.key.code) === 1
  );
  const desiredIndex = codeIndexes.find(
    (index) =>
      index.unique === true &&
      index.partialFilterExpression?.code?.$type === "string"
  );

  for (const index of codeIndexes) {
    if (desiredIndex && index.name === desiredIndex.name) continue;
    await Coupon.collection.dropIndex(index.name);
  }

  if (!desiredIndex) {
    await Coupon.collection.createIndex(
      { code: 1 },
      {
        name: "code_1",
        unique: true,
        partialFilterExpression: { code: { $type: "string" } },
      }
    );
  }
}

async function ensureUniquePublicCode(code, exceptId = null) {
  if (typeof code !== "string" || !code.trim()) return;
  const query = exceptId ? { code, _id: { $ne: exceptId } } : { code };
  const exists = await Coupon.findOne(query).lean();
  if (exists) {
    throw new Error("Kupon kodu zaten mevcut");
  }
}

/** Every coupon, newest first, shaped with assignment/redemption stats. */
export async function listCouponsWithStats() {
  const coupons = await Coupon.find().sort({ createdAt: -1 }).lean();
  if (!coupons.length) return [];

  const couponIds = coupons.map((coupon) => coupon._id);
  const [assignmentAgg, redemptionAgg] = await Promise.all([
    CouponAssignment.aggregate([
      { $match: { coupon: { $in: couponIds } } },
      {
        $group: {
          _id: "$coupon",
          total: { $sum: 1 },
          used: { $sum: { $cond: [{ $gt: ["$uses", 0] }, 1, 0] } },
        },
      },
    ]),
    CouponRedemption.aggregate([
      { $match: { coupon: { $in: couponIds }, uses: { $gt: 0 } } },
      { $group: { _id: "$coupon", users: { $sum: 1 } } },
    ]),
  ]);

  return buildCouponStats(coupons, assignmentAgg, redemptionAgg);
}

/** Creates a coupon and issues personal assignments. Throws on invalid input. */
export async function createCouponWithAssignments(body, assignedBy) {
  await ensureCouponCodeIndex();
  const { document, meta } = buildCouponPayload(body || null, null);
  await ensureUniquePublicCode(document.code);

  const coupon = await Coupon.create(document);
  const assignment = await syncCouponAssignments(
    coupon,
    meta.manualUsers,
    assignedBy
  );

  return {
    coupon: shapeCoupon(coupon, {
      assignmentTotal: assignment.total,
      assignmentUsed: 0,
      redeemedUsers: 0,
    }),
    assignment,
  };
}

/**
 * Updates a coupon and re-syncs its assignments (public coupons lose theirs).
 * Returns null when the coupon does not exist. Throws on invalid input.
 */
export async function updateCouponWithAssignments(id, body, assignedBy) {
  await ensureCouponCodeIndex();
  const coupon = await Coupon.findById(id);
  if (!coupon) return null;

  const { document, meta } = buildCouponPayload(body || {}, coupon);
  await ensureUniquePublicCode(document.code, coupon._id);

  Object.assign(coupon, document);
  await coupon.save();

  let assignment = { total: 0, created: 0, existing: 0, eligible: 0 };
  const shouldAssignNow = parseBooleanInput(body?.assignNow, "assignNow");
  if (coupon.audience === "personal" && shouldAssignNow !== false) {
    assignment = await syncCouponAssignments(coupon, meta.manualUsers, assignedBy);
  } else if (coupon.audience === "public") {
    await CouponAssignment.deleteMany({ coupon: coupon._id });
  }

  const [assignmentUsed, redeemedUsers] = await Promise.all([
    CouponAssignment.countDocuments({ coupon: coupon._id, uses: { $gt: 0 } }),
    CouponRedemption.countDocuments({ coupon: coupon._id, uses: { $gt: 0 } }),
  ]);

  return {
    coupon: shapeCoupon(coupon, {
      assignmentTotal:
        coupon.audience === "personal"
          ? await CouponAssignment.countDocuments({ coupon: coupon._id })
          : 0,
      assignmentUsed,
      redeemedUsers,
    }),
    assignment,
  };
}

/** Removes a coupon together with its assignments and redemptions. */
export async function deleteCouponWithHistory(id) {
  await Promise.all([
    Coupon.findByIdAndDelete(id),
    CouponAssignment.deleteMany({ coupon: id }),
    CouponRedemption.deleteMany({ coupon: id }),
  ]);
}

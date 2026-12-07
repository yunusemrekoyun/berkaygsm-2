// How products are used by sets: usage counts for the admin list, the sets a
// product belongs to, and resolving those sets when the product is deleted.
import mongoose from "mongoose";
import SetModel from "../../models/Set.js";
import StockItem from "../../models/StockItem.js";

function assignSetCount(target, count = 0) {
  const safe = Number.isFinite(count) ? count : 0;
  if (!target || typeof target !== "object") return;
  if (typeof target.set === "function") {
    target.set("setsCount", safe, { strict: false });
  } else {
    target.setsCount = safe;
  }
}

export async function annotateProductsWithSetUsage(products = []) {
  if (!Array.isArray(products) || !products.length) return;

  const idList = [];
  products.forEach((product) => {
    const id =
      product?._id?.toString?.() ||
      product?.id?.toString?.() ||
      null;
    if (id && mongoose.Types.ObjectId.isValid(id)) {
      idList.push(id);
    }
    assignSetCount(product, product?.setsCount ?? 0);
  });

  if (!idList.length) return;

  const objectIds = idList.map((id) => new mongoose.Types.ObjectId(id));
  const stats = await SetModel.aggregate([
    { $match: { "products.product": { $in: objectIds } } },
    { $unwind: "$products" },
    { $match: { "products.product": { $in: objectIds } } },
    {
      $group: {
        _id: "$products.product",
        count: { $sum: 1 },
      },
    },
  ]);

  const counts = new Map(
    stats.map((row) => [row._id?.toString?.() || "", row.count || 0])
  );

  products.forEach((product) => {
    const id =
      product?._id?.toString?.() ||
      product?.id?.toString?.() ||
      null;
    if (!id) return;
    assignSetCount(product, counts.get(id) || 0);
  });
}

export async function fetchSetsForProduct(productId) {
  if (!productId) return [];
  const idStr = productId.toString();
  if (!mongoose.Types.ObjectId.isValid(idStr)) return [];
  const objectId = new mongoose.Types.ObjectId(idStr);
  const sets = await SetModel.find({ "products.product": objectId })
    .select("_id name slug products")
    .lean();
  return sets.map((set) => ({
    id: set._id?.toString?.() || String(set._id),
    name: set.name,
    slug: set.slug,
    productCount: Array.isArray(set.products) ? set.products.length : 0,
  }));
}

/**
 * Applies the admin's choice for the sets that contain a product about to be
 * deleted: "delete_sets" removes them, "detach" pulls the product out (sets
 * left empty are removed). Returns the extra fields of the delete response.
 */
export async function resolveSetsOfDeletedProduct(product, relatedSets, setAction) {
  const responseMeta = {};
  const setObjectIds = relatedSets
    .map((set) => set.id)
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (setAction === "delete_sets") {
    if (setObjectIds.length) {
      await Promise.all([
        SetModel.deleteMany({ _id: { $in: setObjectIds } }),
        StockItem.deleteMany({
          ownerModel: "Set",
          owner: { $in: setObjectIds },
        }),
      ]);
    }
    responseMeta.deletedSets = relatedSets;
  } else if (setAction === "detach") {
    if (setObjectIds.length) {
      await SetModel.updateMany(
        { _id: { $in: setObjectIds } },
        { $pull: { products: { product: product._id } } }
      );

      const emptiedSets = await SetModel.find({
        _id: { $in: setObjectIds },
        $expr: { $eq: [{ $size: "$products" }, 0] },
      })
        .select("_id name slug")
        .lean();

      if (emptiedSets.length) {
        const emptyIds = emptiedSets.map((set) => set._id);
        await Promise.all([
          SetModel.deleteMany({ _id: { $in: emptyIds } }),
          StockItem.deleteMany({
            ownerModel: "Set",
            owner: { $in: emptyIds },
          }),
        ]);
        responseMeta.deletedSets = (responseMeta.deletedSets || []).concat(
          emptiedSets.map((set) => ({
            id: set._id.toString(),
            name: set.name,
            slug: set.slug,
          }))
        );
      }
    }
    responseMeta.detachedFromSets = relatedSets;
  }
  return responseMeta;
}

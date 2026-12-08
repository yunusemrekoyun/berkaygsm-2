import mongoose from "mongoose";
import slugify from "slugify";
import {
  assignSlugWithHistory,
  previousSlugsField,
} from "../utils/slugHistory.js";
import { toNFC } from "../utils/unicodeText.js";

function toSlug(text) {
  const tr = String(text || "")
    .replace(/ğ/g, "g").replace(/Ğ/g, "g")
    .replace(/ş/g, "s").replace(/Ş/g, "s")
    .replace(/ı/g, "i").replace(/İ/g, "i")
    .replace(/ö/g, "o").replace(/Ö/g, "o")
    .replace(/ü/g, "u").replace(/Ü/g, "u")
    .replace(/ç/g, "c").replace(/Ç/g, "c");
  return slugify(tr, { lower: true, strict: true });
}

const ImageSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    publicId: { type: String, required: true },
    width: Number,
    height: Number,
    format: String,
  },
  { _id: false }
);

const AttributeSchema = new mongoose.Schema(
  {
    title: { type: String, default: "" },
    values: { type: [String], default: [] },
    show: { type: Boolean, default: false },
  },
  { _id: false }
);

const AttributeTranslationSchema = new mongoose.Schema(
  {
    title: { type: String, trim: true },
    values: { type: [String], default: undefined },
  },
  { _id: false }
);

const ProductTranslationSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, maxlength: 160, set: toNFC },
    description: { type: String, trim: true },
    careInstructions: { type: String, trim: true },
    details: { type: [String], default: undefined },
    customAttribute: { type: AttributeTranslationSchema, default: undefined },
  },
  { _id: false }
);

const ProductSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160, set: toNFC },
    slug: { type: String, required: true, unique: true, lowercase: true },
    previousSlugs: previousSlugsField,

    // opsiyonel ürün SKU
    sku: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true,
    },

    price: { type: Number, required: true, min: 0 },
    images: { type: [ImageSchema], default: [] },

    colors: { type: [String], default: [] },
    sizes: { type: [String], default: [] },
    showColors: { type: Boolean, default: true },
    showSizes: { type: Boolean, default: true },
    customAttribute: { type: AttributeSchema, default: () => ({}) },

    description: { type: String, default: "" },
    careInstructions: { type: String, default: "" },
    details: { type: [String], default: [] },

    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      default: null,
    },

    isActive: { type: Boolean, default: true },
    listedInCatalog: { type: Boolean, default: true },
    translations: {
      type: new mongoose.Schema(
        {
          tr: { type: ProductTranslationSchema, default: () => ({}) },
          en: { type: ProductTranslationSchema, default: () => ({}) },
          de: { type: ProductTranslationSchema, default: () => ({}) },
        },
        { _id: false }
      ),
      default: () => ({ tr: {} }),
    },
  },
  { timestamps: true }
);

ProductSchema.index({ name: 1 }, { unique: true });
ProductSchema.index({ category: 1 });
// Storefront catalog: active + listed, newest first (shop, home, sitemap).
// _id is the tie-break of the shop/product-list sort, so it is part of the key
// to avoid an in-memory sort.
ProductSchema.index({ isActive: 1, listedInCatalog: 1, createdAt: -1, _id: -1 });

ProductSchema.pre("validate", async function (next) {
  if (this.isModified("name") || !this.slug) {
    const base =
      toSlug(this.name) || "urun";
    let s = base;
    let k = 1;
    while (
      await mongoose.models.Product.exists({ slug: s, _id: { $ne: this._id } })
    ) {
      s = `${base}-${k++}`;
    }
    assignSlugWithHistory(this, s);
  }
  next();
});

export default mongoose.models["Product"] || mongoose.model("Product", ProductSchema);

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

const CategoryTranslationSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, set: toNFC },
  },
  { _id: false }
);

const CategorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, set: toNFC },
    slug: { type: String, required: true, unique: true, lowercase: true },
    previousSlugs: previousSlugsField,
    parent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      default: null,
    },
    level: { type: Number, default: 0, min: 0, max: 2 },
    ancestors: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Category",
      },
    ],
    image: { type: ImageSchema, default: null },
    sortOrder: { type: Number, default: 0 },
    translations: {
      type: new mongoose.Schema(
        {
          tr: { type: CategoryTranslationSchema, default: () => ({}) },
          en: { type: CategoryTranslationSchema, default: () => ({}) },
          de: { type: CategoryTranslationSchema, default: () => ({}) },
        },
        { _id: false }
      ),
      default: () => ({ tr: {} }),
    },
  },
  { timestamps: true }
);

CategorySchema.index({ name: 1, parent: 1 }, { unique: true });

CategorySchema.pre("validate", async function (next) {
  if (this.isModified("name") || !this.slug) {
    const baseSlug = toSlug(this.name);
    let slugCandidate = baseSlug;
    let counter = 1;

    while (
      await mongoose.models.Category.exists({
        slug: slugCandidate,
        _id: { $ne: this._id },
      })
    ) {
      slugCandidate = `${baseSlug}-${counter++}`;
    }
    assignSlugWithHistory(this, slugCandidate);
  }

  if (!this.parent) {
    this.level = 0;
    this.ancestors = [];
    return next();
  }

  const parent = await mongoose.models.Category.findById(this.parent);
  if (!parent) {
    return next(new Error("Parent category not found"));
  }
  if (parent.level >= 2) {
    return next(new Error("Category tree cannot be deeper than 3 levels"));
  }

  this.level = parent.level + 1;
  this.ancestors = [...(parent.ancestors || []), parent._id];
  next();
});

CategorySchema.virtual("isLeaf").get(function () {
  return this.level === 2;
});

export default mongoose.models["Category"] || mongoose.model("Category", CategorySchema);

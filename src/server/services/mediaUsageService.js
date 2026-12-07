// Finds where a media asset (by publicId) is still referenced, so the media
// library can refuse to delete files that would break the storefront.
import Product from "../models/Product.js";
import SetModel from "../models/Set.js";
import Category from "../models/Category.js";
import Hero from "../models/Hero.js";
import Campaign from "../models/Campaign.js";
import About from "../models/About.js";
import ContactConfig from "../models/ContactConfig.js";
import AnnouncementBanner from "../models/AnnouncementBanner.js";
import ServiceRecord from "../models/ServiceRecord.js";
import UserDetails from "../models/UserDetails.js";

const MAX_NAMES_PER_SOURCE = 5;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Each source: model, label shown to the owner, publicId paths and the field
 * used as the record name. `textPaths` are free-text fields checked with a
 * substring match (the announcement banner only carries text).
 */
export const MEDIA_USAGE_SOURCES = [
  { key: "product", label: "Ürün", model: Product, paths: ["images.publicId"], nameField: "name" },
  { key: "category", label: "Kategori", model: Category, paths: ["image.publicId"], nameField: "name" },
  { key: "set", label: "Set", model: SetModel, paths: ["images.publicId"], nameField: "name" },
  {
    key: "hero",
    label: "Ana sayfa görseli",
    model: Hero,
    paths: ["image.publicId", "video.publicId"],
    nameField: "title",
  },
  { key: "campaign", label: "Kampanya", model: Campaign, paths: ["image.publicId"], nameField: "name" },
  {
    key: "announcement",
    label: "Duyuru bandı",
    model: AnnouncementBanner,
    textPaths: ["text"],
    nameField: "",
  },
  {
    key: "about",
    label: "Hakkımızda sayfası",
    model: About,
    paths: ["heroImage.publicId", "leftImage.publicId", "materialsImage.publicId"],
    nameField: "",
  },
  { key: "contact", label: "İletişim sayfası", model: ContactConfig, paths: ["heroImage.publicId"], nameField: "" },
  {
    key: "service_record",
    label: "Servis kaydı",
    model: ServiceRecord,
    paths: ["images.publicId"],
    nameField: "trackingNo",
  },
  { key: "avatar", label: "Kullanıcı profil fotoğrafı", model: UserDetails, paths: ["avatar.publicId"], nameField: "" },
];

function buildSourceFilter(source, publicId) {
  const conditions = [
    ...(source.paths || []).map((path) => ({ [path]: publicId })),
    ...(source.textPaths || []).map((path) => ({
      [path]: { $regex: escapeRegex(publicId) },
    })),
  ];
  return conditions.length === 1 ? conditions[0] : { $or: conditions };
}

/**
 * @param {string} publicId
 * @param {Array} [sources]
 * @returns {Promise<Array<{ key: string, label: string, count: number, names: string[] }>>}
 */
export async function findMediaUsages(publicId, sources = MEDIA_USAGE_SOURCES) {
  const id = String(publicId || "").trim();
  if (!id) return [];

  const results = await Promise.all(
    sources.map(async (source) => {
      const filter = buildSourceFilter(source, id);
      const query = source.model.find(filter).limit(MAX_NAMES_PER_SOURCE + 1);
      if (source.nameField) query.select(source.nameField);
      const [docs, count] = await Promise.all([
        query.lean(),
        source.model.countDocuments(filter),
      ]);
      if (!count) return null;
      const names = source.nameField
        ? docs
            .map((doc) => String(doc?.[source.nameField] || "").trim())
            .filter(Boolean)
            .slice(0, MAX_NAMES_PER_SOURCE)
        : [];
      return { key: source.key, label: source.label, count, names };
    })
  );

  return results.filter(Boolean);
}

/** "Ürün: Kılıf A, Kılıf B; Kategori: Kılıflar" */
export function describeMediaUsages(usages = []) {
  return usages
    .map((usage) => {
      if (!usage.names?.length) return usage.label;
      const extra = usage.count > usage.names.length ? ` ve ${usage.count - usage.names.length} diğer` : "";
      return `${usage.label}: ${usage.names.join(", ")}${extra}`;
    })
    .join("; ");
}

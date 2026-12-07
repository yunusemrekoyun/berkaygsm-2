// One URL form for category listings: /shop?category=<slug>. Used by the
// header, the shop filters, the sitemap and canonical links. Falls back to the
// id only when a node has no slug (old id links are redirected to the slug).

export function categoryParamValue(category) {
  if (!category) return "";
  if (typeof category === "string") return category.trim();
  const slug = typeof category.slug === "string" ? category.slug.trim() : "";
  if (slug) return slug;
  const id = category.id ?? category._id;
  return id ? String(id).trim() : "";
}

export function categoryShopPath(category) {
  const value = categoryParamValue(category);
  return value ? `/shop?category=${encodeURIComponent(value)}` : "/shop";
}

export function isObjectIdLike(value) {
  return typeof value === "string" && /^[0-9a-fA-F]{24}$/.test(value);
}

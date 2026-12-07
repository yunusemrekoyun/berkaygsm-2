// Slug history for products, categories and sets. When a renamed document gets
// a new slug, the old one is kept in `previousSlugs` so old links (Google,
// shared links, bookmarks) can be redirected to the new URL.

const MAX_PREVIOUS_SLUGS = 20;

export const previousSlugsField = Object.freeze({
  type: [String],
  default: [],
  index: true,
});

/**
 * Returns the history list after a slug change from `oldSlug` to `newSlug`.
 * The current slug is never kept in the history, and the newest old slug
 * comes first.
 */
export function nextPreviousSlugs(previous = [], oldSlug, newSlug) {
  const current = String(newSlug || "").trim().toLowerCase();
  const old = String(oldSlug || "").trim().toLowerCase();
  const list = Array.isArray(previous)
    ? previous.map((slug) => String(slug || "").trim().toLowerCase())
    : [];
  const merged = old && old !== current ? [old, ...list] : list;
  return Array.from(new Set(merged.filter((slug) => slug && slug !== current))).slice(
    0,
    MAX_PREVIOUS_SLUGS,
  );
}

/** For pre("validate") hooks: assigns `newSlug` and records the old one. */
export function assignSlugWithHistory(doc, newSlug) {
  const oldSlug = doc.isNew ? "" : doc.slug;
  if (oldSlug === newSlug) return;
  doc.previousSlugs = nextPreviousSlugs(doc.previousSlugs, oldSlug, newSlug);
  doc.slug = newSlug;
}

// Site-wide SEO constants. Every page builds its URLs and defaults from here so
// canonical links, Open Graph tags, JSON-LD and the sitemap agree.

const DEFAULT_SITE_URL = "https://www.ceplife.com";

export const BRAND_NAME = "CepLife";
export const DEFAULT_TITLE = "CepLife — Telefon Aksesuarları";
export const DEFAULT_DESCRIPTION =
  "Telefonunuz için kılıf, ekran koruyucu, şarj aleti ve daha fazlası. Hızlı kargo, güvenli ödeme, uygun fiyat.";
export const DEFAULT_OG_IMAGE = {
  path: "/og-image.png",
  width: 1200,
  height: 630,
  alt: "CepLife — Telefon Aksesuarları",
};
export const LOGO_PATH = "/ceplife-logo-cropped.png";
export const CURRENCY = "TRY";

export function normalizeSiteUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return DEFAULT_SITE_URL;
  try {
    const url = new URL(raw);
    return url.origin;
  } catch {
    return DEFAULT_SITE_URL;
  }
}

export const SITE_URL = normalizeSiteUrl(process.env.NEXT_PUBLIC_SITE_URL);

/**
 * Turns a site path ("/shop?category=kilif") into an absolute URL on the
 * public site. Absolute http(s) URLs (e.g. media.ceplife.com images) are
 * returned unchanged.
 */
export function absoluteUrl(pathOrUrl = "/", siteUrl = SITE_URL) {
  const value = String(pathOrUrl || "").trim();
  if (/^https?:\/\//i.test(value)) return value;
  const path = value.startsWith("/") ? value : `/${value}`;
  return `${normalizeSiteUrl(siteUrl)}${path}`;
}

/** Plain-text summary for meta descriptions: strips tags, squashes spaces, cuts at a word. */
export function toMetaDescription(value, maxLength = 160) {
  const text = String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[\s,.;:–—-]+$/, "")}…`;
}

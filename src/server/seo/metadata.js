// Central builders for Next.js `metadata` objects. Pages never assemble
// title/description/canonical/Open Graph by hand; they call one of these so
// every page gets a unique title, a self-referencing canonical and the same
// Open Graph/Twitter defaults.

import { categoryShopPath } from "../../lib/categoryUrl.js";
import {
  BRAND_NAME,
  DEFAULT_DESCRIPTION,
  DEFAULT_OG_IMAGE,
  DEFAULT_TITLE,
  absoluteUrl,
  toMetaDescription,
} from "./site.js";

const NOINDEX_ROBOTS = Object.freeze({
  index: false,
  follow: true,
  googleBot: { index: false, follow: true },
});

function resolveImage(image, alt) {
  if (!image) {
    return {
      url: absoluteUrl(DEFAULT_OG_IMAGE.path),
      width: DEFAULT_OG_IMAGE.width,
      height: DEFAULT_OG_IMAGE.height,
      alt: DEFAULT_OG_IMAGE.alt,
    };
  }
  const url = typeof image === "string" ? image : image.url;
  if (!url) return resolveImage(null);
  const resolved = { url: absoluteUrl(url), alt: alt || BRAND_NAME };
  if (typeof image === "object") {
    if (Number(image.width) > 0) resolved.width = Number(image.width);
    if (Number(image.height) > 0) resolved.height = Number(image.height);
  }
  return resolved;
}

/**
 * @param {object} options
 * @param {string} [options.title]        Page title; the root template adds " | CepLife".
 * @param {boolean} [options.absoluteTitle] Use the title as-is (home page).
 * @param {string} [options.description]
 * @param {string} [options.path]          Site path for the canonical URL ("/shop").
 * @param {string|object} [options.image]  Share image (URL or {url,width,height}).
 * @param {boolean} [options.noindex]
 * @param {string|null} [options.ogType]   og:type; null when the page renders its own
 *                                          (Next only knows website/article, not product).
 */
export function buildPageMetadata({
  title,
  absoluteTitle = false,
  description,
  path,
  image = null,
  noindex = false,
  ogType = "website",
} = {}) {
  const pageTitle = String(title || "").trim() || DEFAULT_TITLE;
  const shareTitle =
    absoluteTitle || pageTitle === DEFAULT_TITLE
      ? pageTitle
      : `${pageTitle} | ${BRAND_NAME}`;
  const pageDescription =
    toMetaDescription(description) || DEFAULT_DESCRIPTION;
  const canonical = path ? absoluteUrl(path) : null;
  const shareImage = resolveImage(image, pageTitle);

  const metadata = {
    title: absoluteTitle ? { absolute: pageTitle } : pageTitle,
    description: pageDescription,
    openGraph: {
      ...(ogType ? { type: ogType } : {}),
      siteName: BRAND_NAME,
      locale: "tr_TR",
      title: shareTitle,
      description: pageDescription,
      images: [shareImage],
      ...(canonical ? { url: canonical } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title: shareTitle,
      description: pageDescription,
      images: [shareImage.url],
    },
  };

  if (canonical) metadata.alternates = { canonical };
  if (noindex) metadata.robots = NOINDEX_ROBOTS;
  return metadata;
}

/** Private / transactional pages: own title, no canonical, not indexed. */
export function buildNoindexMetadata(title) {
  return {
    title: String(title || "").trim() || DEFAULT_TITLE,
    robots: NOINDEX_ROBOTS,
  };
}

// Static storefront pages. Keys are route paths.
export const STATIC_PAGE_SEO = Object.freeze({
  "/": {
    title: DEFAULT_TITLE,
    absoluteTitle: true,
    description:
      "Telefonunuz için kılıf, ekran koruyucu, şarj aleti, kulaklık ve daha fazlası CepLife'ta. Hızlı kargo, güvenli ödeme ve uygun fiyat.",
  },
  "/shop": {
    title: "Tüm Ürünler",
    description:
      "Telefon kılıfı, ekran koruyucu, şarj aleti ve kablo modellerinin tamamı tek sayfada. Uygun fiyat, hızlı kargo ve güvenli ödeme ile CepLife.",
  },
  "/sets": {
    title: "Aksesuar Setleri",
    description:
      "Birlikte daha avantajlı telefon aksesuarı setleri. Kılıf, ekran koruyucu ve şarj ürünlerini set fiyatıyla CepLife'tan alın.",
  },
  "/about": {
    title: "Hakkımızda",
    description:
      "CepLife'ı tanıyın: telefon aksesuarlarında kaliteli ürün, uygun fiyat ve güler yüzlü hizmet anlayışımız.",
  },
  "/faq": {
    title: "Sıkça Sorulan Sorular",
    description:
      "Sipariş, ödeme, kargo, iade ve değişim hakkında en çok sorulan soruların yanıtları CepLife SSS sayfasında.",
  },
  "/contact": {
    title: "İletişim",
    description:
      "CepLife ile iletişime geçin: mağaza adresi, çalışma saatleri, telefon ve e-posta bilgileri ile iletişim formu.",
  },
  "/terms": {
    title: "Kullanım Koşulları",
    description:
      "CepLife web sitesinin ve alışveriş hizmetlerinin kullanım koşulları.",
  },
  "/privacy": {
    title: "Gizlilik Politikası",
    description:
      "CepLife'ın kişisel verilerinizi nasıl topladığı, kullandığı ve koruduğu hakkında bilgiler.",
  },
  "/shipping-returns": {
    title: "Kargo ve İade",
    description:
      "CepLife kargo süreleri, gönderim ücretleri, iade ve değişim koşulları hakkında bilmeniz gerekenler.",
  },
  "/mesafeli-satis-sozlesmesi": {
    title: "Mesafeli Satış Sözleşmesi",
    description:
      "CepLife'tan yapılan alışverişlerde geçerli mesafeli satış sözleşmesi: teslimat, cayma hakkı, iade ve şikâyet süreçleri.",
  },
  "/on-bilgilendirme-formu": {
    title: "Ön Bilgilendirme Formu",
    description:
      "CepLife siparişleri için ön bilgilendirme formu: satıcı bilgileri, ödeme, teslimat ve cayma hakkı koşulları.",
  },
  "/satici-bilgileri": {
    title: "Satıcı Bilgileri",
    description:
      "CepLife satıcı bilgileri: unvan, adres, vergi dairesi, vergi numarası ve iletişim bilgileri.",
  },
});

export function buildStaticPageMetadata(path, overrides = {}) {
  const entry = STATIC_PAGE_SEO[path] || {};
  return buildPageMetadata({ ...entry, path, ...overrides });
}

/**
 * Content pages (about, faq, ...): the admin's own SEO title/description win
 * when filled in, the static defaults otherwise.
 */
export function buildContentPageMetadata(path, data) {
  const seo = data && typeof data === "object" ? data.seo || {} : {};
  const overrides = {};
  if (typeof seo.title === "string" && seo.title.trim()) {
    overrides.title = seo.title.trim();
  }
  if (typeof seo.description === "string" && seo.description.trim()) {
    overrides.description = seo.description.trim();
  }
  return buildStaticPageMetadata(path, overrides);
}

// Pages that must never be indexed (cart, checkout, account, admin, ...).
export const NOINDEX_PAGE_TITLES = Object.freeze({
  cart: "Sepetim",
  checkout: "Ödeme",
  checkoutSuccess: "Sipariş Sonucu",
  account: "Hesabım",
  admin: "Yönetim Paneli",
  forgotPassword: "Şifremi Unuttum",
  resetPassword: "Şifre Sıfırlama",
  notFound: "Sayfa Bulunamadı",
  error: "Bir Sorun Oluştu",
});

export function buildCategoryMetadata(category) {
  const name = String(category?.name || "").trim();
  if (!name) return buildStaticPageMetadata("/shop");
  return buildPageMetadata({
    title: name,
    description: `${name} modelleri CepLife'ta. Uygun fiyat, hızlı kargo ve güvenli ödeme ile ${name.toLocaleLowerCase("tr-TR")} seçeneklerini keşfedin.`,
    path: categoryShopPath(category),
    image: category?.image || null,
  });
}

/**
 * Metadata for /shop. When the category could not be resolved (database
 * unreachable) the page is a fallback shell: noindex and no canonical, so a
 * category URL is never folded into /shop.
 */
export function buildShopMetadata({ category = null, searchQuery = "", unresolved = false } = {}) {
  if (unresolved) return buildNoindexMetadata("Ürünler");
  if (category) return buildCategoryMetadata(category);
  return buildStaticPageMetadata("/shop", {
    // Search results are not landing pages.
    noindex: Boolean(searchQuery),
  });
}

function firstImage(images) {
  if (!Array.isArray(images)) return null;
  return images.find((image) => image?.url) || null;
}

export function buildProductMetadata(product) {
  const name = String(product?.name || "").trim();
  const description =
    toMetaDescription(product?.description) ||
    `${name} uygun fiyat ve hızlı kargoyla CepLife'ta.`;
  return buildPageMetadata({
    title: name,
    description,
    path: `/product/${product?.slug || ""}`,
    image: firstImage(product?.images) || product?.image || null,
    ogType: null,
  });
}

export function buildSetMetadata(setDoc) {
  const name = String(setDoc?.name || "").trim();
  const description =
    toMetaDescription(setDoc?.description) ||
    `${name} setini avantajlı set fiyatıyla CepLife'tan alın.`;
  return buildPageMetadata({
    title: name,
    description,
    path: `/set/${setDoc?.slug || ""}`,
    image: firstImage(setDoc?.images),
  });
}

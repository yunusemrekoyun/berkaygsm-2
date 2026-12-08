// schema.org JSON-LD builders and a safe serializer.

import { computeAvailableStock } from "../utils/productHelpers.js";
import {
  BRAND_NAME,
  CURRENCY,
  LOGO_PATH,
  SITE_URL,
  absoluteUrl,
  toMetaDescription,
} from "./site.js";

const SCHEMA = "https://schema.org";

/**
 * JSON for a <script type="application/ld+json"> block.
 *
 * "<", ">" and "&" are escaped so no value can close the script tag. "/" is
 * escaped too: the same markup is repeated inside the React Server Component
 * payload as an escaped JS string, and scrapers that pull URLs out of that
 * payload used to request things like "/logo.png\\\"" (the "%5C" 404s in the
 * logs). With "\/" in place there is no plain URL left for them to grab.
 * JSON parsers read all of these escapes back to the original characters.
 */
export function serializeJsonLd(data) {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\//g, "\\/")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function buildOrganizationJsonLd(siteUrl = SITE_URL) {
  return {
    "@context": SCHEMA,
    "@type": "Organization",
    name: BRAND_NAME,
    url: siteUrl,
    logo: absoluteUrl(LOGO_PATH, siteUrl),
    contactPoint: {
      "@type": "ContactPoint",
      telephone: "+905522174343",
      contactType: "customer service",
      availableLanguage: "Turkish",
    },
  };
}

export function buildWebsiteJsonLd(siteUrl = SITE_URL) {
  return {
    "@context": SCHEMA,
    "@type": "WebSite",
    name: BRAND_NAME,
    url: siteUrl,
    inLanguage: "tr-TR",
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${siteUrl}/shop?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
  };
}

/** @param {{name: string, path?: string}[]} items  last item is the current page */
export function buildBreadcrumbJsonLd(items = []) {
  const list = items.filter((item) => item && String(item.name || "").trim());
  if (!list.length) return null;
  return {
    "@context": SCHEMA,
    "@type": "BreadcrumbList",
    itemListElement: list.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: String(item.name).trim(),
      ...(item.path ? { item: absoluteUrl(item.path) } : {}),
    })),
  };
}

function formatPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return number.toFixed(2);
}

function collectImageUrls(images = [], fallback = null) {
  const urls = (Array.isArray(images) ? images : [])
    .map((image) => (typeof image === "string" ? image : image?.url))
    .filter((url) => typeof url === "string" && url.trim())
    .map((url) => absoluteUrl(url.trim()));
  if (!urls.length && fallback) urls.push(absoluteUrl(fallback));
  return Array.from(new Set(urls));
}

export function resolveAvailability(product) {
  const inventory = Array.isArray(product?.inventory) ? product.inventory : [];
  // Checkout rejects a product without stock rows, so it cannot be bought.
  if (inventory.length === 0) return `${SCHEMA}/OutOfStock`;
  const stock = computeAvailableStock(product, { for: "catalog" });
  return stock > 0 ? `${SCHEMA}/InStock` : `${SCHEMA}/OutOfStock`;
}

export function buildProductJsonLd(product) {
  if (!product?.name || !product?.slug) return null;
  const url = absoluteUrl(`/product/${product.slug}`);
  const price = formatPrice(product.finalPrice ?? product.price);
  const listPrice = formatPrice(product.price);
  const images = collectImageUrls(product.images, LOGO_PATH);
  const description = toMetaDescription(product.description, 5000);

  const offer = {
    "@type": "Offer",
    url,
    priceCurrency: CURRENCY,
    ...(price ? { price } : {}),
    availability: resolveAvailability(product),
    itemCondition: `${SCHEMA}/NewCondition`,
    seller: { "@type": "Organization", name: BRAND_NAME },
  };
  if (price && listPrice && Number(listPrice) > Number(price)) {
    // Discounted: expose the pre-discount price as the strikethrough price.
    offer.priceSpecification = {
      "@type": "UnitPriceSpecification",
      priceType: `${SCHEMA}/StrikethroughPrice`,
      price: listPrice,
      priceCurrency: CURRENCY,
    };
  }

  const data = {
    "@context": SCHEMA,
    "@type": "Product",
    name: String(product.name).trim(),
    url,
    image: images,
    brand: { "@type": "Brand", name: BRAND_NAME },
    offers: offer,
  };
  if (description) data.description = description;
  if (product.sku) data.sku = String(product.sku);
  if (product.category?.name) data.category = String(product.category.name);
  return data;
}

/**
 * The product's category as a node of the flattened storefront category tree
 * (which carries the parent `path`), so product and category breadcrumbs
 * match. Falls back to the given category.
 */
export function withCategoryPath(category, nodes = []) {
  const id = String(category?.id || category?._id || "");
  if (!id || !Array.isArray(nodes)) return category;
  return nodes.find((node) => String(node?.id || "") === id) || category;
}

/** Breadcrumb trail for a category view: Ana Sayfa › Ürünler › parents › category. */
export function categoryTrail(category, categoryPath) {
  const trail = [
    { name: "Ana Sayfa", path: "/" },
    { name: "Ürünler", path: "/shop" },
  ];
  (category?.path || []).forEach((node) => {
    trail.push({ name: node.name, path: categoryPath(node) });
  });
  if (category?.name) {
    trail.push({ name: category.name, path: categoryPath(category) });
  }
  return trail;
}

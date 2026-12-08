import { Suspense } from "react";
import { notFound, permanentRedirect } from "next/navigation";
import ProductDetailPage from "../../../../screens/ProductDetailPage.jsx";
import { DEFAULT_LANG } from "../../../../constants/lang.js";
import {
  findRenamedProductSlug,
  flattenCategoryTree,
  getProductPageData,
  getStorefrontCategoryTree,
} from "../../../../server/services/storefrontPrefetchService.js";
import {
  buildNoindexMetadata,
  buildProductMetadata,
} from "../../../../server/seo/metadata.js";
import {
  buildBreadcrumbJsonLd,
  buildProductJsonLd,
  categoryTrail,
  resolveAvailability,
  withCategoryPath,
} from "../../../../server/seo/jsonLd.js";
import JsonLd from "../../../../server/seo/JsonLd.jsx";
import { categoryShopPath } from "../../../../lib/categoryUrl.js";

/**
 * Loads the product or ends the request: 308 to the canonical URL for an
 * id-based link, other casing or a renamed product, 404 for a missing/hidden
 * one. Returns null when the database is
 * unreachable, so the page can still render and fetch in the browser.
 */
async function loadProduct(slug) {
  if (!slug) notFound();
  let data;
  try {
    data = await getProductPageData(slug, DEFAULT_LANG);
  } catch {
    return null;
  }
  if (data?.product) return data;

  let renamedSlug = null;
  try {
    renamedSlug = await findRenamedProductSlug(slug);
  } catch {
    return null;
  }
  if (renamedSlug) permanentRedirect(`/product/${encodeURIComponent(renamedSlug)}`);
  notFound();
}

async function resolveSlug(params) {
  const resolvedParams = await params;
  return String(resolvedParams?.slug || "");
}

export async function generateMetadata({ params }) {
  const data = await loadProduct(await resolveSlug(params));
  // Database unreachable: the browser loads the product, but this empty shell
  // must not be indexed or canonicalised.
  if (!data?.product) return buildNoindexMetadata("Ürün");
  return buildProductMetadata(data.product);
}

export default async function Page({ params }) {
  const slug = await resolveSlug(params);
  const data = await loadProduct(slug);
  const product = data?.product || null;
  let category = product?.category?.name ? product.category : null;
  if (category) {
    try {
      // The tree node carries the parent categories for the breadcrumb.
      category = withCategoryPath(
        category,
        flattenCategoryTree(await getStorefrontCategoryTree(DEFAULT_LANG))
      );
    } catch {
      // Keep the product's own category when the tree is unavailable.
    }
  }

  return (
    <>
      {product ? (
        <>
          {/* Next's metadata API has no og:type "product"; React hoists these into <head>. */}
          <meta property="og:type" content="product" />
          <meta
            property="product:price:amount"
            content={Number(product.finalPrice ?? product.price ?? 0).toFixed(2)}
          />
          <meta property="product:price:currency" content="TRY" />
          <meta
            property="product:availability"
            content={
              resolveAvailability(product).endsWith("InStock")
                ? "in stock"
                : "out of stock"
            }
          />
          <JsonLd
            data={[
              buildProductJsonLd(product),
              buildBreadcrumbJsonLd([
                ...categoryTrail(category, categoryShopPath),
                { name: product.name, path: `/product/${product.slug}` },
              ]),
            ]}
          />
        </>
      ) : null}
      <Suspense fallback={null}>
        <ProductDetailPage
          initialSlug={slug}
          initialProduct={product}
          initialSimilar={data?.similar || []}
          initialError={null}
          initialLang={DEFAULT_LANG}
        />
      </Suspense>
    </>
  );
}

import { Suspense } from "react";
import { notFound, permanentRedirect } from "next/navigation";
import ShopPage from "../../../screens/ShopPage.jsx";
import { DEFAULT_LANG } from "../../../constants/lang.js";
import {
  getShopPageData,
  resolveShopCategory,
} from "../../../server/services/storefrontPrefetchService.js";
import {
  buildCategoryMetadata,
  buildStaticPageMetadata,
} from "../../../server/seo/metadata.js";
import {
  buildBreadcrumbJsonLd,
  categoryTrail,
} from "../../../server/seo/jsonLd.js";
import JsonLd from "../../../server/seo/JsonLd.jsx";
import { categoryShopPath } from "../../../lib/categoryUrl.js";

function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function toQueryString(searchParams, overrides = {}) {
  const params = new URLSearchParams();
  Object.entries({ ...searchParams, ...overrides }).forEach(([key, value]) => {
    const single = firstValue(value);
    if (single !== undefined && single !== null && single !== "") {
      params.set(key, String(single));
    }
  });
  const query = params.toString();
  return query ? `?${query}` : "";
}

/**
 * Works out which listing /shop shows. Old id-based or renamed category
 * links get a 308 to the slug URL, unknown categories a 404. If the database
 * is unreachable the page falls back to the unfiltered, browser-loaded shop.
 */
async function resolveShopView(searchParamsPromise) {
  const searchParams = (await searchParamsPromise) || {};
  const categoryParam = String(firstValue(searchParams.category) || "").trim();
  const searchQuery = String(firstValue(searchParams.q) || "").trim();
  if (!categoryParam) return { searchParams, category: null, searchQuery };

  let resolved;
  try {
    resolved = await resolveShopCategory(categoryParam, DEFAULT_LANG);
  } catch {
    return { searchParams, category: null, searchQuery, unresolved: true };
  }
  if (resolved.redirectTo?.slug) {
    permanentRedirect(
      `/shop${toQueryString(searchParams, { category: resolved.redirectTo.slug })}`,
    );
  }
  if (resolved.missing || !resolved.category) notFound();
  return { searchParams, category: resolved.category, searchQuery };
}

export async function generateMetadata({ searchParams }) {
  const view = await resolveShopView(searchParams);
  const metadata = view.category
    ? buildCategoryMetadata(view.category)
    : buildStaticPageMetadata("/shop", {
        // Search results are not landing pages.
        noindex: Boolean(view.searchQuery),
      });
  return metadata;
}

export default async function Page({ searchParams }) {
  const view = await resolveShopView(searchParams);
  const initialData = view.unresolved
    ? null
    : await getShopPageData(DEFAULT_LANG, { category: view.category }).catch(
        () => null,
      );

  return (
    <>
      {view.category ? (
        <JsonLd
          data={buildBreadcrumbJsonLd(
            categoryTrail(view.category, categoryShopPath),
          )}
        />
      ) : null}
      <Suspense fallback={null}>
        <ShopPage initialData={initialData} initialLang={DEFAULT_LANG} />
      </Suspense>
    </>
  );
}

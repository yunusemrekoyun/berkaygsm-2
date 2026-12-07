import { Suspense } from "react";
import SetsPage from "../../../screens/SetsPage.jsx";
import { DEFAULT_LANG } from "../../../constants/lang.js";
import { getSetsPageData } from "../../../server/services/storefrontPrefetchService.js";
import { buildStaticPageMetadata } from "../../../server/seo/metadata.js";
import { buildBreadcrumbJsonLd } from "../../../server/seo/jsonLd.js";
import JsonLd from "../../../server/seo/JsonLd.jsx";

async function loadSets() {
  try {
    return await getSetsPageData(DEFAULT_LANG);
  } catch {
    // null: the screen fetches in the browser.
    return null;
  }
}

export async function generateMetadata() {
  const sets = await loadSets();
  // An empty set list is a thin page; keep it out of the index until sets exist.
  return buildStaticPageMetadata("/sets", {
    noindex: Array.isArray(sets) && sets.length === 0,
  });
}

export default async function Page() {
  const initialSets = await loadSets();

  return (
    <>
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: "Ana Sayfa", path: "/" },
          { name: "Setler", path: "/sets" },
        ])}
      />
      <Suspense fallback={null}>
        <SetsPage initialSets={initialSets} initialLang={DEFAULT_LANG} />
      </Suspense>
    </>
  );
}

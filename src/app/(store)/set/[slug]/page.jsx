import { Suspense } from "react";
import { notFound, permanentRedirect } from "next/navigation";
import SetDetailsPage from "../../../../screens/SetDetailsPage.jsx";
import { DEFAULT_LANG } from "../../../../constants/lang.js";
import {
  findRenamedSetSlug,
  getSetPageData,
  getSetsPageData,
} from "../../../../server/services/storefrontPrefetchService.js";
import {
  buildNoindexMetadata,
  buildSetMetadata,
} from "../../../../server/seo/metadata.js";
import { buildBreadcrumbJsonLd } from "../../../../server/seo/jsonLd.js";
import JsonLd from "../../../../server/seo/JsonLd.jsx";

/**
 * Loads a visible set or ends the request: 308 to the canonical URL for an
 * id-based link, other casing or a renamed set, 404 for a missing/hidden one. Returns null when the database is unreachable, so the
 * page still renders and fetches in the browser.
 */
async function loadSet(slug) {
  if (!slug) notFound();
  let setDoc;
  try {
    setDoc = await getSetPageData(slug, DEFAULT_LANG);
  } catch {
    return null;
  }
  if (setDoc) return setDoc;

  let renamedSlug = null;
  try {
    renamedSlug = await findRenamedSetSlug(slug);
  } catch {
    return null;
  }
  if (renamedSlug) permanentRedirect(`/set/${encodeURIComponent(renamedSlug)}`);
  notFound();
}

async function resolveSlug(params) {
  const resolvedParams = await params;
  return String(resolvedParams?.slug || "");
}

export async function generateMetadata({ params }) {
  const setDoc = await loadSet(await resolveSlug(params));
  // Database unreachable: the browser loads the set, but this empty shell
  // must not be indexed or canonicalised.
  if (!setDoc) return buildNoindexMetadata("Set");
  return buildSetMetadata(setDoc);
}

export default async function Page({ params }) {
  const slug = await resolveSlug(params);
  const setDoc = await loadSet(slug);
  const allSets = setDoc
    ? await getSetsPageData(DEFAULT_LANG).catch(() => null)
    : null;

  return (
    <>
      {setDoc ? (
        <JsonLd
          data={buildBreadcrumbJsonLd([
            { name: "Ana Sayfa", path: "/" },
            { name: "Setler", path: "/sets" },
            { name: setDoc.name, path: `/set/${setDoc.slug}` },
          ])}
        />
      ) : null}
      <Suspense fallback={null}>
        <SetDetailsPage
          initialSlug={slug}
          initialSet={setDoc}
          initialSets={allSets}
          initialLang={DEFAULT_LANG}
        />
      </Suspense>
    </>
  );
}

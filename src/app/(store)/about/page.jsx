import { Suspense } from "react";
import AboutPage from "../../../screens/AboutPage.jsx";
import { DEFAULT_LANG } from "../../../constants/lang.js";
import { getContentPageData } from "../../../server/services/storefrontPrefetchService.js";
import { buildContentPageMetadata } from "../../../server/seo/metadata.js";

export async function generateMetadata() {
  const data = await getContentPageData("about", DEFAULT_LANG);
  return buildContentPageMetadata("/about", data);
}

export default async function Page() {
  // undefined on a database error: the screen then fetches in the browser.
  const initialData = await getContentPageData("about", DEFAULT_LANG);

  return (
    <Suspense fallback={null}>
      <AboutPage initialData={initialData} initialLang={DEFAULT_LANG} />
    </Suspense>
  );
}

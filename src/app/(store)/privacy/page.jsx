import { Suspense } from "react";
import PrivacyPolicyPage from "../../../screens/PrivacyPolicyPage.jsx";
import { DEFAULT_LANG } from "../../../constants/lang.js";
import { getContentPageData } from "../../../server/services/storefrontPrefetchService.js";
import { buildContentPageMetadata } from "../../../server/seo/metadata.js";

export async function generateMetadata() {
  const data = await getContentPageData("privacy", DEFAULT_LANG);
  return buildContentPageMetadata("/privacy", data);
}

export default async function Page() {
  // undefined on a database error: the screen then fetches in the browser.
  const initialData = await getContentPageData("privacy", DEFAULT_LANG);

  return (
    <Suspense fallback={null}>
      <PrivacyPolicyPage initialData={initialData} initialLang={DEFAULT_LANG} />
    </Suspense>
  );
}

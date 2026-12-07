import HomePage from "../../screens/HomePage.jsx";
import { DEFAULT_LANG } from "../../constants/lang.js";
import { getHomePageData } from "../../server/services/storefrontPrefetchService.js";
import { buildStaticPageMetadata } from "../../server/seo/metadata.js";

export const metadata = buildStaticPageMetadata("/");

export default async function Page() {
  // On a database error the page still renders and loads its data in the browser.
  const initialData = await getHomePageData(DEFAULT_LANG).catch(() => null);

  return <HomePage initialData={initialData} initialLang={DEFAULT_LANG} />;
}

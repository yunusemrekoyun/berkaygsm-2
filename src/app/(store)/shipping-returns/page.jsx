import { Suspense } from "react";
import ShippingReturnsPage from "../../../screens/ShippingReturnsPage.jsx";
import { DEFAULT_LANG } from "../../../constants/lang.js";
import { getContentPageData } from "../../../server/services/storefrontPrefetchService.js";
import { buildContentPageMetadata } from "../../../server/seo/metadata.js";

export async function generateMetadata() {
  const data = await getContentPageData("shippingReturns", DEFAULT_LANG);
  return buildContentPageMetadata("/shipping-returns", data);
}

export default async function Page() {
  // undefined on a database error: the screen then fetches in the browser.
  const initialData = await getContentPageData("shippingReturns", DEFAULT_LANG);

  return (
    <Suspense fallback={null}>
      <ShippingReturnsPage initialData={initialData} initialLang={DEFAULT_LANG} />
    </Suspense>
  );
}

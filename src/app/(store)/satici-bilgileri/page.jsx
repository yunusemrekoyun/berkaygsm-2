import { Suspense } from "react";
import { buildStaticPageMetadata } from "../../../server/seo/metadata.js";
import SellerInfoPage from "../../../screens/legal/SellerInfoPage.jsx";

export const metadata = buildStaticPageMetadata("/satici-bilgileri");

export default function Page() {
  return (
    <Suspense fallback={null}>
      <SellerInfoPage />
    </Suspense>
  );
}

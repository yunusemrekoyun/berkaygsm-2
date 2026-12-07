import { Suspense } from "react";
import CartPage from "../../../screens/CartPage.jsx";
import {
  NOINDEX_PAGE_TITLES,
  buildNoindexMetadata,
} from "../../../server/seo/metadata.js";

export const metadata = buildNoindexMetadata(NOINDEX_PAGE_TITLES.cart);

export default function Page() {
  return (
    <Suspense fallback={null}>
      <CartPage />
    </Suspense>
  );
}

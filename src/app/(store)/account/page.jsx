import { Suspense } from "react";
import AuthSelector from "../../../components/auth/AuthSelector.jsx";
import {
  NOINDEX_PAGE_TITLES,
  buildNoindexMetadata,
} from "../../../server/seo/metadata.js";

export const metadata = buildNoindexMetadata(NOINDEX_PAGE_TITLES.account);

export default function Page() {
  return (
    <Suspense fallback={null}>
      <AuthSelector />
    </Suspense>
  );
}

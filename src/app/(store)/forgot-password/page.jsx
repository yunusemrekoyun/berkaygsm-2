import { Suspense } from "react";
import ForgotPasswordPage from "../../../screens/ForgotPasswordPage.jsx";
import {
  NOINDEX_PAGE_TITLES,
  buildNoindexMetadata,
} from "../../../server/seo/metadata.js";

export const metadata = buildNoindexMetadata(NOINDEX_PAGE_TITLES.forgotPassword);

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ForgotPasswordPage />
    </Suspense>
  );
}

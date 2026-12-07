import { Suspense } from "react";
import ResetPasswordPage from "../../../screens/ResetPasswordPage.jsx";
import {
  NOINDEX_PAGE_TITLES,
  buildNoindexMetadata,
} from "../../../server/seo/metadata.js";

export const metadata = {
  ...buildNoindexMetadata(NOINDEX_PAGE_TITLES.resetPassword),
  // The reset token is in the URL; never send it to other sites as a referrer.
  referrer: "no-referrer",
};

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordPage />
    </Suspense>
  );
}

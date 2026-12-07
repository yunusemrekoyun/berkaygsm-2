import { Suspense } from "react";
import { buildStaticPageMetadata } from "../../../server/seo/metadata.js";
import LegalDocumentPage from "../../../screens/legal/LegalDocumentPage.jsx";
import { LEGAL_DOCUMENT_KEYS } from "../../../server/legal/documents.js";

export const metadata = buildStaticPageMetadata("/mesafeli-satis-sozlesmesi");

export default function Page() {
  return (
    <Suspense fallback={null}>
      <LegalDocumentPage documentKey={LEGAL_DOCUMENT_KEYS.distanceSales} />
    </Suspense>
  );
}

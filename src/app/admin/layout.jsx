import { Suspense } from "react";
import AdminGateClient from "../../components/admin/AdminGateClient.jsx";
import { getSiteModeSnapshot } from "../../server/services/siteModeService.js";
import {
  NOINDEX_PAGE_TITLES,
  buildNoindexMetadata,
} from "../../server/seo/metadata.js";

export const dynamic = "force-dynamic";

export const metadata = {
  ...buildNoindexMetadata(NOINDEX_PAGE_TITLES.admin),
  robots: { index: false, follow: false },
};

export default async function AdminRootLayout({ children }) {
  const siteMode = await getSiteModeSnapshot();

  return (
    <Suspense fallback={null}>
      <AdminGateClient
        maintenanceModeEnabled={Boolean(siteMode?.maintenanceModeEnabled)}
      >
        {children}
      </AdminGateClient>
    </Suspense>
  );
}

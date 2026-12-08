import { Suspense } from "react";
import AdminGateClient from "../../components/admin/AdminGateClient.jsx";
import ColorNamesBootstrap from "../../components/ColorNamesBootstrap.jsx";
import { getSiteModeSnapshot } from "../../server/services/siteModeService.js";
import { loadColorNamesSafe } from "../../server/services/colorNameService.js";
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
  const [siteMode, colorNames] = await Promise.all([
    getSiteModeSnapshot(),
    loadColorNamesSafe(),
  ]);

  return (
    <ColorNamesBootstrap names={colorNames}>
      <Suspense fallback={null}>
        <AdminGateClient
          maintenanceModeEnabled={Boolean(siteMode?.maintenanceModeEnabled)}
        >
          {children}
        </AdminGateClient>
      </Suspense>
    </ColorNamesBootstrap>
  );
}

import { Suspense } from "react";
import RootLayout from "../../components/layout/RootLayout.jsx";
import MaintenanceModeScreen from "../../components/maintenance/MaintenanceModeScreen.jsx";
import RouteMemory from "../../components/RouteMemory.jsx";
import ConsentAwareVisitTracker from "../../components/analytics/ConsentAwareVisitTracker.jsx";
import {
  getStoreLayoutSnapshot,
  getStorefrontCategoryTree,
} from "../../server/services/storefrontPrefetchService.js";

export const dynamic = "force-dynamic";

async function loadCategoryTree() {
  try {
    return await getStorefrontCategoryTree();
  } catch {
    // The header fetches the tree in the browser when it gets none here.
    return null;
  }
}

export default async function StoreLayout({ children }) {
  // Cached and tagged; falls back to "open, no banner" if the database is
  // briefly unreachable, so a blip never takes the storefront down.
  const snapshot = await getStoreLayoutSnapshot();
  if (snapshot.maintenanceModeEnabled) {
    return <MaintenanceModeScreen />;
  }

  const initialCategoryTree = await loadCategoryTree();

  // Pages render without a Suspense boundary around them on purpose: a page
  // that calls notFound() or redirect() must do so before the response
  // starts, so the client gets a real 404/308 status.
  return (
    <RootLayout
      initialCategoryTree={initialCategoryTree}
      initialBanner={snapshot.banner}
    >
      <Suspense fallback={null}>
        <RouteMemory />
      </Suspense>
      <Suspense fallback={null}>
        <ConsentAwareVisitTracker />
      </Suspense>
      {children}
    </RootLayout>
  );
}

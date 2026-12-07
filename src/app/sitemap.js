import { getSitemapData } from "../server/services/storefrontPrefetchService.js";
import { buildSitemapEntries } from "../server/seo/sitemap.js";

// Built from the database on request (cached and refreshed on catalog
// writes), so new products show up and the build needs no database access.
export const dynamic = "force-dynamic";

export default async function sitemap() {
  try {
    return buildSitemapEntries(await getSitemapData());
  } catch {
    return buildSitemapEntries(null);
  }
}

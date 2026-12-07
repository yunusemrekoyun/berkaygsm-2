import {
  NOINDEX_PAGE_TITLES,
  buildNoindexMetadata,
} from "../../../../server/seo/metadata.js";

// The success page itself is a client component, so its metadata lives here.
export const metadata = buildNoindexMetadata(NOINDEX_PAGE_TITLES.checkoutSuccess);

export default function CheckoutSuccessLayout({ children }) {
  return children;
}

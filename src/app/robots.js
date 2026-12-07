import { SITE_URL } from "../server/seo/site.js";

// Cart, checkout and account pages are left crawlable on purpose: they carry
// a noindex robots meta tag, which crawlers only see if they may fetch them.
export default function robots() {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/admin", "/api/", "/checkout/success"],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}

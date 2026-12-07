import { Plus_Jakarta_Sans, Source_Serif_4 } from "next/font/google";
import "./globals.css";
import Providers from "./providers.jsx";
import { Analytics } from "@vercel/analytics/next";
import JsonLd from "../server/seo/JsonLd.jsx";
import { buildPageMetadata } from "../server/seo/metadata.js";
import {
  buildOrganizationJsonLd,
  buildWebsiteJsonLd,
} from "../server/seo/jsonLd.js";
import {
  BRAND_NAME,
  DEFAULT_DESCRIPTION,
  DEFAULT_TITLE,
  SITE_URL,
} from "../server/seo/site.js";

const brandSans = Plus_Jakarta_Sans({
  subsets: ["latin", "latin-ext"],
  variable: "--font-brand-sans",
  display: "swap",
});

const brandSerif = Source_Serif_4({
  subsets: ["latin", "latin-ext"],
  variable: "--font-brand-serif",
  display: "swap",
});

const DEFAULT_THEME_VARS = {
  "--color-primary": "#0c4a6e",
  "--color-secondary": "#0369a1",
  "--color-accent": "#38bdf8",
  "--color-accent-hover": "#0ea5e9",
  "--color-surface": "#f0f9ff",
  "--color-surface-light": "#f5fbff",
  "--color-surface-hover": "#ffffff",
  "--color-border": "#bae6fd",
  "--color-contact-bg": "#f5fbff",
  "--color-bg-admin": "#f7fbff",
  "--color-text-admin": "#0b2a45",
  "--color-bg-card": "#ffffff",
  "--color-bg-hover": "#e0f2fe",
  "--color-bg-sidebar": "#0ea5e9",
  "--color-text-sidebar": "#ffffff",
  "--color-text-admin-muted": "#64748b",
  "--color-border-admin": "#bae6fd",
};

const siteDefaults = buildPageMetadata({
  title: DEFAULT_TITLE,
  absoluteTitle: true,
  description: DEFAULT_DESCRIPTION,
});

// Site-wide defaults only. No canonical here: each page sets its own
// (a root canonical made every page point at the home page).
export const metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: BRAND_NAME,
  title: {
    default: DEFAULT_TITLE,
    template: `%s | ${BRAND_NAME}`,
  },
  description: DEFAULT_DESCRIPTION,
  openGraph: siteDefaults.openGraph,
  twitter: siteDefaults.twitter,
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true },
  },
};

export default function RootLayout({ children }) {
  const enableVercelInsights = process.env.VERCEL === "1";

  return (
    <html
      lang="tr"
      style={DEFAULT_THEME_VARS}
      className={`${brandSans.variable} ${brandSerif.variable}`}
    >
      <head>
        <JsonLd data={[buildOrganizationJsonLd(), buildWebsiteJsonLd()]} />
      </head>
      <body className="font-sans">
        <Providers enableVercelInsights={enableVercelInsights}>
          {children}
        </Providers>
        {enableVercelInsights ? <Analytics /> : null}
      </body>
    </html>
  );
}

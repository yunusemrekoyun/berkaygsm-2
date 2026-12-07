import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const routerDomAlias = path.resolve(
  __dirname,
  "src/lib/next-router-dom.js"
);
const turbopackAlias = {
  "react-router-dom": "./src/lib/next-router-dom.js",
};

const mediaOrigin = (() => {
  const candidate =
    process.env.NEXT_PUBLIC_MEDIA_BASE_URL ||
    process.env.MEDIA_PUBLIC_BASE_URL ||
    "https://media.ceplife.com";
  try {
    return new URL(candidate).origin;
  } catch {
    return "https://media.ceplife.com";
  }
})();

// next/image optimizer (/_next/image) only proxies images matching these
// patterns. Cloudinary is a shared host, so without a path restriction anyone
// could feed the optimizer files from their own Cloudinary account. Restrict
// to https and to our own cloud; if CLOUDINARY_CLOUD_NAME is not set at build
// time fall back to the whole host (still https only) so images keep working.
export function buildImageRemotePatterns(cloudName = process.env.CLOUDINARY_CLOUD_NAME) {
  const normalizedCloud = String(cloudName || "").trim();
  const pattern = {
    protocol: "https",
    hostname: "res.cloudinary.com",
  };
  if (/^[A-Za-z0-9_-]+$/.test(normalizedCloud)) {
    pattern.pathname = `/${normalizedCloud}/**`;
  }
  return [pattern];
}

const NOINDEX_HEADER = { key: "X-Robots-Tag", value: "noindex, nofollow" };

// Private pages that must never be indexed, whatever their own metadata says.
const NOINDEX_PATHS = [
  "/admin",
  "/admin/:path*",
  "/forgot-password",
  "/reset-password",
  "/reset-password/:path*",
];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * X-Robots-Tag rules: the whole site on non-production hosts (staging runs
 * the same build and must not compete with www in search results) and the
 * private paths everywhere. NOINDEX_HOSTS is a comma-separated host list.
 */
export function buildNoindexHeaderRules(
  hostList = process.env.NOINDEX_HOSTS ?? "staging.ceplife.com"
) {
  const hosts = String(hostList || "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => /^[a-z0-9.-]+$/.test(host));

  const rules = NOINDEX_PATHS.map((source) => ({
    source,
    headers: [NOINDEX_HEADER],
  }));

  if (hosts.length) {
    rules.push({
      source: "/:path*",
      has: [
        {
          type: "host",
          value: `(?:${hosts.map(escapeRegex).join("|")})`,
        },
      ],
      headers: [NOINDEX_HEADER],
    });
  }

  return rules;
}

const securityHeaders = (() => {
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "object-src 'none'",
    `img-src 'self' data: blob: https://res.cloudinary.com ${mediaOrigin} https://www.google.com https://maps.googleapis.com https://maps.gstatic.com`,
    `media-src 'self' data: blob: https://res.cloudinary.com ${mediaOrigin}`,
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com",
    `connect-src 'self' https://api.cloudinary.com https://res.cloudinary.com ${mediaOrigin} https://www.google.com https://maps.googleapis.com https://maps.gstatic.com https://challenges.cloudflare.com`,
    "frame-src 'self' https://www.google.com https://maps.google.com https://challenges.cloudflare.com",
    "worker-src 'self' blob:",
  ].join("; ");

  const headers = [
    {
      key: "Content-Security-Policy",
      value: csp.replace(/\s{2,}/g, " ").trim(),
    },
    {
      key: "Referrer-Policy",
      value: "strict-origin-when-cross-origin",
    },
    {
      key: "X-Content-Type-Options",
      value: "nosniff",
    },
    {
      key: "X-Frame-Options",
      value: "SAMEORIGIN",
    },
    {
      key: "Permissions-Policy",
      value:
        "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), usb=()",
    },
  ];

  if (process.env.NODE_ENV === "production") {
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=31536000; includeSubDomains; preload",
    });
  }

  return headers;
})();

const nextConfig = {
  poweredByHeader: false,
  output: "standalone",
  experimental: {
    externalDir: true,
  },
  images: {
    remotePatterns: buildImageRemotePatterns(),
  },
  turbopack: {
    resolveAlias: turbopackAlias,
  },
  webpack: (config) => {
    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      "react-router-dom": routerDomAlias,
    };
    return config;
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      ...buildNoindexHeaderRules(),
    ];
  },
};

export default nextConfig;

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
    ];
  },
};

export default nextConfig;

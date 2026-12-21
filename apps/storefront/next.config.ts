import type { NextConfig } from 'next';

const rawStorefrontApiUrl =
  process.env.NEXT_PUBLIC_STOREFRONT_API_URL ||
  process.env.NEXT_PUBLIC_API_BASE_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  'http://localhost:4000/api/v1';

const normalizedStorefrontApiUrl =
  rawStorefrontApiUrl.endsWith('/api/v1') || rawStorefrontApiUrl.endsWith('/api')
    ? rawStorefrontApiUrl
    : `${rawStorefrontApiUrl.replace(/\/$/, '')}/api/v1`;

// Staging builds use a relative API URL (/api/v1). The storefront server then forwards /api/* to the API
// container on the private Docker network (merged from the staging-only config, 2026-11-19).
const rawInternalOrigin =
  process.env.INTERNAL_API_ORIGIN ||
  (process.env.API_INTERNAL_URL ? process.env.API_INTERNAL_URL.replace(/\/api(\/v1)?\/?$/, '') : '') ||
  'http://mrs_api:4000';
const internalApiOrigin = rawInternalOrigin.replace(/\/$/, '');
const useInternalApiRewrite = normalizedStorefrontApiUrl.startsWith('/');

// Catalogue & Studio Enquiry mode (same flag as src/lib/commerce-mode.ts). While prices are not live, the
// price-band collections have nothing honest to show, so they redirect (temporarily) to the full catalogue.
const checkoutEnabled = process.env.NEXT_PUBLIC_ONLINE_CHECKOUT_ENABLED === 'true';
// Canonical handles used by the storefront code, plus the short forms customers/links also use.
const PRICE_BAND_COLLECTION_HANDLES = [
  'under-15k',
  '15k-to-25k',
  '25k-to-50k',
  '50k-and-above',
  '15k-25k',
  '25k-50k',
  'above-50k',
];

const nextConfig: NextConfig = {
  // Optional separate build directory (e.g. verification builds next to a running `next dev`). Default unchanged.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  // Emit <title>/meta description inside <head> for every user agent (default streams them into <body>, which
  // Lighthouse reports as a missing meta description).
  htmlLimitedBots: /.*/,
  env: {
    NEXT_PUBLIC_API_BASE_URL: normalizedStorefrontApiUrl,
  },
  async redirects() {
    // One canonical URL per page (duplicate-content fix): /pages/<x> -> /<x>.
    const canonical = [
      { source: '/pages/about-us', destination: '/about-us', permanent: true },
      { source: '/pages/contact', destination: '/contact', permanent: true },
      { source: '/pages/order-tracking', destination: '/order-tracking', permanent: true },
      { source: '/pages/wishlist', destination: '/wishlist', permanent: true },
    ];
    if (checkoutEnabled) return canonical;
    return [
      ...canonical,
      ...PRICE_BAND_COLLECTION_HANDLES.map((handle) => ({
        source: `/collections/${handle}`,
        destination: '/collections/all',
        permanent: false,
      })),
    ];
  },
  async rewrites() {
    return useInternalApiRewrite
      ? [{ source: '/api/:path*', destination: `${internalApiOrigin}/api/:path*` }]
      : [];
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'i1dtfi-iv.myshopify.com',
      },
    ],
  },
};

export default nextConfig;


import type { MetadataRoute } from 'next';
import { getSiteUrl } from '../lib/site-url';
import { internalApiOrigin } from '../lib/page-metadata';
import { PRODUCT_LINES } from '../lib/catalogue-nav';

export const dynamic = 'force-dynamic';

interface SitemapProduct {
  handle?: string;
  status?: string;
  updatedAt?: string;
}

/** Same public API the product pages use (internal origin on the server). Never throws: an outage just yields no product URLs. */
async function fetchActiveProductHandles(): Promise<SitemapProduct[]> {
  try {
    const res = await fetch(`${internalApiOrigin()}/api/products?limit=1000`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const data = (await res.json()) as { products?: SitemapProduct[]; items?: SitemapProduct[] };
    const list = Array.isArray(data.products) ? data.products : Array.isArray(data.items) ? data.items : [];
    return list.filter((item) => typeof item.handle === 'string' && item.handle.length > 0 && (!item.status || item.status === 'ACTIVE'));
  } catch {
    return [];
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = getSiteUrl();
  const now = new Date();

  const staticRoutes: MetadataRoute.Sitemap = [
    { url: `${siteUrl}/`, lastModified: now, changeFrequency: 'daily', priority: 1.0 },
    { url: `${siteUrl}/collections/all`, lastModified: now, changeFrequency: 'daily', priority: 0.9 },
    { url: `${siteUrl}/collections/rings`, lastModified: now, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${siteUrl}/collections/earrings`, lastModified: now, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${siteUrl}/collections/necklaces`, lastModified: now, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${siteUrl}/collections/bracelets`, lastModified: now, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${siteUrl}/collections/pendants`, lastModified: now, changeFrequency: 'weekly', priority: 0.8 },
    ...PRODUCT_LINES.map((l) => ({ url: `${siteUrl}/collections/${l.handle}`, lastModified: now, changeFrequency: 'weekly' as const, priority: 0.7 })),
    { url: `${siteUrl}/about-us`, lastModified: now, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${siteUrl}/contact`, lastModified: now, changeFrequency: 'monthly', priority: 0.7 },
  ];

  const activeProducts = await fetchActiveProductHandles();
  const productRoutes: MetadataRoute.Sitemap = activeProducts.map((p) => ({
    url: `${siteUrl}/products/${encodeURIComponent(p.handle!)}`,
    lastModified: p.updatedAt ? new Date(p.updatedAt) : now,
    changeFrequency: 'weekly',
    priority: 0.85,
  }));

  return [...staticRoutes, ...productRoutes];
}

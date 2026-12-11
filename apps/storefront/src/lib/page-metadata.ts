import type { Metadata } from 'next';
import type { JewelleryProductSpec } from '@mrs/shared';
import { getSiteUrl } from './site-url';

/**
 * Server-side helpers for per-page <title>, description, canonical and Open Graph tags. Storefront pages are
 * client components, so each route segment gets a small server layout.tsx that calls these.
 */

export const BRAND_SUFFIX = 'Mangal Royal Studio';

/** Real product photograph (SKUDRG00038, rose-gold ring) used when a page has no image of its own. */
export const DEFAULT_OG_IMAGE_PATH =
  '/api/public/product-images/WOMEN_RINGS/SKUDRG00038/SKUDRG00038_p01_r1c1.png';

export function internalApiOrigin(): string {
  const raw =
    process.env.INTERNAL_API_ORIGIN ||
    (process.env.API_INTERNAL_URL ? process.env.API_INTERNAL_URL.replace(/\/api(\/v1)?\/?$/, '') : '') ||
    'http://localhost:4000';
  return raw.replace(/\/+$/, '');
}

/** Absolute URL for an image path such as /api/public/product-images/... (as served by the public site). */
export function absoluteUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${getSiteUrl()}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
}

export type PublicProductLookup =
  | { state: 'found'; product: JewelleryProductSpec }
  | { state: 'not_found' }
  | { state: 'error' };

/**
 * Public product by handle or SKU. The public API only serves ACTIVE products, so DRAFT/ARCHIVED/unknown
 * handles come back as 404 -> 'not_found'. Network/5xx problems are 'error' (never treated as not-found, so
 * an API outage cannot turn every product page into a 404). Never throws.
 */
export async function lookupPublicProduct(handleOrSku: string): Promise<PublicProductLookup> {
  if (!handleOrSku) return { state: 'not_found' };
  try {
    const res = await fetch(`${internalApiOrigin()}/api/products/${encodeURIComponent(handleOrSku)}`, {
      next: { revalidate: 60 },
      signal: AbortSignal.timeout(4000),
    });
    if (res.status === 404) return { state: 'not_found' };
    if (!res.ok) return { state: 'error' };
    const data = (await res.json()) as { product?: JewelleryProductSpec };
    return data.product ? { state: 'found', product: data.product } : { state: 'not_found' };
  } catch {
    return { state: 'error' };
  }
}

/**
 * The public (ACTIVE-only) catalogue, fetched on the server so pages can ship real content in their first HTML.
 * Returns null on any failure (the client-side catalogue load then fills the page). Never throws.
 */
export async function fetchPublicCatalogue(): Promise<JewelleryProductSpec[] | null> {
  try {
    const res = await fetch(`${internalApiOrigin()}/api/v1/products`, {
      next: { revalidate: 60 },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { products?: JewelleryProductSpec[] };
    return Array.isArray(data.products) ? data.products : null;
  } catch {
    return null;
  }
}

/** Public (ACTIVE-only) product by handle or SKU, or null. Never throws. */
export async function fetchPublicProduct(handleOrSku: string): Promise<JewelleryProductSpec | null> {
  const result = await lookupPublicProduct(handleOrSku);
  return result.state === 'found' ? result.product : null;
}

/** Decoded route param, lower-cased (matches how the product pages resolve handles). */
export function normaliseHandleParam(raw: string): string {
  try {
    return decodeURIComponent(raw || '').toLowerCase();
  } catch {
    return (raw || '').toLowerCase();
  }
}

/** Trim to a meta-description-friendly length on a word boundary. */
export function clampDescription(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

/** Standard metadata block: "<title> | Mangal Royal Studio", description, canonical, OG + Twitter card. */
export function buildPageMetadata(options: {
  title: string;
  description: string;
  path: string;
  imagePath?: string;
  imageAlt?: string;
  type?: 'website' | 'article';
}): Metadata {
  const fullTitle = `${options.title} | ${BRAND_SUFFIX}`;
  const description = clampDescription(options.description);
  const image = absoluteUrl(options.imagePath || DEFAULT_OG_IMAGE_PATH);
  const url = `${getSiteUrl()}${options.path}`;
  return {
    title: { absolute: fullTitle },
    description,
    alternates: { canonical: options.path },
    openGraph: {
      type: options.type || 'website',
      url,
      siteName: BRAND_SUFFIX,
      title: fullTitle,
      description,
      images: [{ url: image, alt: options.imageAlt || options.title }],
    },
    twitter: {
      card: 'summary_large_image',
      title: fullTitle,
      description,
      images: [image],
    },
  };
}

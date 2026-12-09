import { buildShopifyImageSrcSet } from './storefront-data';

/**
 * Studio product photographs are served from `/product-images/` as three files with the same stem:
 * `<name>.png` (800px, the fallback), `<name>.webp` (800px) and `<name>_zoom.webp` (long edge 1800px).
 */
function studioVariantUrl(src: string, suffix: string): string | null {
  if (!src || !src.includes('/product-images/')) return null;
  const [path, query] = src.split('?');
  if (!/\.png$/i.test(path!) || /_zoom\.[a-z]+$/i.test(path!)) return null;
  return path!.replace(/\.png$/i, suffix) + (query ? `?${query}` : '');
}

/** Dedicated zoom file for a studio photograph: `<name>.png` -> `<name>_zoom.webp`. Null for any other URL. */
export function zoomVariantUrl(src: string): string | null {
  return studioVariantUrl(src, '_zoom.webp');
}

/** Same-size WebP of a studio photograph: `<name>.png` -> `<name>.webp`. Null for any other URL. */
export function webpVariantUrl(src: string): string | null {
  return studioVariantUrl(src, '.webp');
}

/**
 * srcSet/sizes for any product photograph (gallery, cards, menu promo). Studio photographs: the 800px `.webp`
 * as 1x and the `_zoom.webp` as 2x; the caller keeps `src` as the `.png`, which SafeImage retries if the chosen
 * srcSet candidate fails. Shopify CDN images get a width-descriptor srcSet with `sizes`. Anything else: none.
 */
export function productImageSources(
  src: string,
  sizes: string,
  shopifyWidths?: readonly number[]
): { srcSet?: string; sizes?: string } {
  const zoom = zoomVariantUrl(src);
  const webp = webpVariantUrl(src);
  if (zoom && webp && !/[\s,]/.test(src + zoom + webp)) return { srcSet: `${webp} 1x, ${zoom} 2x` };
  const shopify = buildShopifyImageSrcSet(src, shopifyWidths);
  return shopify ? { srcSet: shopify, sizes } : {};
}

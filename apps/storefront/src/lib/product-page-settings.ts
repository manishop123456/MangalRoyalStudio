import { DEFAULT_PRODUCT_PAGE_SETTINGS, readProductPageSettings, type ProductPageSettings } from '@mrs/shared';
import { internalApiOrigin } from './page-metadata';

/**
 * Admin product-page settings, fetched on the server (revalidated every 60 s like the product itself).
 * Any failure falls back to the defaults, which hide the exchange line and the dispatch line.
 */
export async function fetchProductPageSettings(): Promise<ProductPageSettings> {
  try {
    const res = await fetch(`${internalApiOrigin()}/api/public/product-page-settings`, {
      next: { revalidate: 60 },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { ...DEFAULT_PRODUCT_PAGE_SETTINGS };
    const data = (await res.json()) as { settings?: unknown };
    return readProductPageSettings(data.settings);
  } catch {
    return { ...DEFAULT_PRODUCT_PAGE_SETTINGS };
  }
}

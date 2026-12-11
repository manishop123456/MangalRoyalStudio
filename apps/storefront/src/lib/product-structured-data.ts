import type { JewelleryProductSpec } from '@mrs/shared';
import { absoluteUrl, BRAND_SUFFIX } from './page-metadata';
import { getSiteUrl } from './site-url';
import { stockState } from './stock';

/**
 * schema.org Product JSON-LD for a product page (Google product snippets / merchant listings).
 *
 * Price rule: an Offer (price, INR, InStock / OutOfStock) is emitted ONLY when the server says the product is priced
 * (priceOnRequest === false) and returns a positive calculated price. Price-on-request products carry no
 * offers and no price of any kind, so no amount is ever published for them. Availability follows ready stock:
 * InStock while the one tagged piece is in stock, OutOfStock once it is sold.
 */
export function productStructuredData(product: JewelleryProductSpec): Record<string, unknown> {
  const url = `${getSiteUrl()}/products/${product.handle}`;
  const imagePaths = [product.imageUrl, ...(product.galleryImages ?? [])].filter(
    (src): src is string => typeof src === 'string' && src.length > 0
  );
  const images = [...new Set(imagePaths.map(absoluteUrl))];
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    '@id': `${url}#product`,
    name: product.title,
    sku: product.sku,
    brand: { '@type': 'Brand', name: BRAND_SUFFIX },
    url,
  };
  if (images.length) data.image = images;
  if (product.description) data.description = product.description;
  const price = pricedAmount(product);
  if (price !== null) {
    data.offers = {
      '@type': 'Offer',
      url,
      price,
      priceCurrency: 'INR',
      availability:
        stockState(product) === 'sold'
          ? 'https://schema.org/OutOfStock'
          : stockState(product) === 'reserved'
            ? 'https://schema.org/LimitedAvailability'
            : 'https://schema.org/InStock',
      itemCondition: 'https://schema.org/NewCondition',
    };
  }
  return data;
}

/** The live calculated price in whole rupees, or null when the product is Price on request. */
export function pricedAmount(product: JewelleryProductSpec): number | null {
  const por = product.priceOnRequest ?? product.priceBreakup?.priceOnRequest;
  if (por !== false) return null;
  const raw = product.priceBreakup?.finalProposedPriceInr ?? product.effectivePriceInr;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

/** Serialised for a <script type="application/ld+json"> body; "<" is escaped so the text cannot close the tag. */
export function jsonLdScriptBody(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

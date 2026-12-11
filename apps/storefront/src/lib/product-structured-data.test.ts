import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JewelleryProductSpec } from '@mrs/shared';
import { jsonLdScriptBody, pricedAmount, productStructuredData } from './product-structured-data';

const base = {
  sku: 'SKUDTG00149',
  handle: 'skudtg00149',
  title: 'Royal Studio Statement Jewellery Set — Design DTG00149',
  description: 'Authentic Mangal Royal Studio Pendants piece (Reference SKUDTG00149).',
  imageUrl: '/api/public/product-images/SET_2_0/SKUDTG00149/SKUDTG00149_p01_r1c1.png',
  galleryImages: [
    '/api/public/product-images/SET_2_0/SKUDTG00149/SKUDTG00149_p01_r1c1.png',
    '/api/public/product-images/SET_2_0/SKUDTG00149/SKUDTG00149_p02_r1c2.png',
  ],
  currentShopifyPriceInr: '99999.00',
  diamondComponents: [],
};
const priced = {
  ...base,
  priceOnRequest: false,
  inventoryQuantity: 1,
  effectivePriceInr: '113976.00',
  priceBreakup: { priceOnRequest: false, finalProposedPriceInr: '113976.00' },
} as unknown as JewelleryProductSpec;
const por = {
  ...base,
  priceOnRequest: true,
  effectivePriceInr: '113976.00',
} as unknown as JewelleryProductSpec;

describe('productStructuredData', () => {
  const saved = process.env.SITE_URL;
  beforeEach(() => {
    process.env.SITE_URL = 'https://mangalroyalstudio.com';
  });
  afterEach(() => {
    process.env.SITE_URL = saved;
  });

  it('sold piece (stock 0): the offer says OutOfStock', () => {
    const d = productStructuredData({ ...priced, inventoryQuantity: 0 } as JewelleryProductSpec);
    expect((d.offers as Record<string, unknown>).availability).toBe('https://schema.org/OutOfStock');
  });

  it('priced product: name, image, sku, brand, description and an INR InStock offer', () => {
    const d = productStructuredData(priced);
    expect(d).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: priced.title,
      sku: 'SKUDTG00149',
      brand: { '@type': 'Brand', name: 'Mangal Royal Studio' },
      description: priced.description,
      url: 'https://mangalroyalstudio.com/products/skudtg00149',
      offers: {
        '@type': 'Offer',
        price: 113976,
        priceCurrency: 'INR',
        availability: 'https://schema.org/InStock',
      },
    });
    expect(d.image).toEqual([
      'https://mangalroyalstudio.com/api/public/product-images/SET_2_0/SKUDTG00149/SKUDTG00149_p01_r1c1.png',
      'https://mangalroyalstudio.com/api/public/product-images/SET_2_0/SKUDTG00149/SKUDTG00149_p02_r1c2.png',
    ]);
  });

  it('price-on-request product: no offers and no amount anywhere', () => {
    const d = productStructuredData(por);
    expect(d.offers).toBeUndefined();
    const text = JSON.stringify(d);
    expect(text).not.toMatch(/price/i);
    expect(text).not.toContain('113976');
    expect(text).not.toContain('99999');
    // Ready stock is not stated for price-on-request pieces: no availability claim of any kind.
    expect(text).not.toMatch(/availability|InStock|OutOfStock|PreOrder|BackOrder|MadeToOrder/i);
  });

  it('never prices a product whose price-on-request state is unknown', () => {
    const unknown = { ...base, effectivePriceInr: '113976.00' } as unknown as JewelleryProductSpec;
    expect(pricedAmount(unknown)).toBeNull();
    expect(pricedAmount({ ...priced, priceBreakup: undefined, effectivePriceInr: '0' } as JewelleryProductSpec)).toBeNull();
  });

  it('escapes "<" so the JSON cannot close the script tag', () => {
    const body = jsonLdScriptBody({ description: '</script><script>alert(1)</script>' });
    expect(body).not.toContain('<');
    expect(JSON.parse(body)).toEqual({ description: '</script><script>alert(1)</script>' });
  });
});

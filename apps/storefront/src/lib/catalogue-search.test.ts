import { describe, expect, it } from 'vitest';
import type { JewelleryProductSpec } from '@mrs/shared';
import { STOREFRONT_PRODUCTS } from './storefront-data';
import { getAvailableDiamondShapes, getVerifiedPurities, searchProducts } from './storefront-helpers';

/** Minimal catalogue product shaped like the live API (no spec row => fallback metal fields). */
function product(sku: string, title: string, category: string, extra: Partial<JewelleryProductSpec> = {}) {
  return {
    ...STOREFRONT_PRODUCTS[0]!,
    id: sku,
    sku,
    handle: sku.toLowerCase(),
    title,
    category,
    metalPurity: '18K',
    metalColor: 'YELLOW_GOLD',
    specificationVerified: false,
    diamondComponents: [],
    status: 'ACTIVE',
    ...extra,
  } as JewelleryProductSpec;
}

const catalogue = [
  product('SKUDRG00038', "Royal Studio Women's Ring — Design DRG00038", 'Rings'),
  product('SKURIGO2920', 'Royal Studio Italian-Style Ring — Design RIGO2920', 'Rings'),
  product('SKUDTG00022', 'Royal Studio Signature Earrings — Design DTG00022', 'Earrings'),
  product('SKUBRG00271', 'Royal Studio Signature Bracelet — Design BRG00271', 'Bracelets'),
  product('SKUPDG00007', 'Royal Studio Pendant Jewellery Set — Design PDG00007', 'Pendants'),
];

const skus = (list: JewelleryProductSpec[]) => list.map((p) => p.sku).sort();

describe('searchProducts', () => {
  it('matches whole words, so "ring"/"rings" never return earrings', () => {
    expect(skus(searchProducts(catalogue, 'ring'))).toEqual(['SKUDRG00038', 'SKURIGO2920']);
    expect(skus(searchProducts(catalogue, 'Rings'))).toEqual(['SKUDRG00038', 'SKURIGO2920']);
    expect(skus(searchProducts(catalogue, 'earring'))).toEqual(['SKUDTG00022']);
  });

  it('treats diamond / lab grown as catalogue-wide and ignores them next to other words', () => {
    expect(searchProducts(catalogue, 'diamond')).toHaveLength(catalogue.length);
    expect(searchProducts(catalogue, 'lab-grown')).toHaveLength(catalogue.length);
    expect(searchProducts(catalogue, 'lab grown diamonds')).toHaveLength(catalogue.length);
    expect(skus(searchProducts(catalogue, 'diamond bracelet'))).toEqual(['SKUBRG00271']);
  });

  it('finds SKUs with or without the SKU prefix and with hyphens', () => {
    expect(skus(searchProducts(catalogue, 'DRG00038'))).toEqual(['SKUDRG00038']);
    expect(skus(searchProducts(catalogue, 'skudrg00038'))).toEqual(['SKUDRG00038']);
    expect(skus(searchProducts([...catalogue, STOREFRONT_PRODUCTS[1]!], STOREFRONT_PRODUCTS[1]!.sku))).toEqual([
      STOREFRONT_PRODUCTS[1]!.sku,
    ]);
  });

  it('searches category names (pendant -> Pendants)', () => {
    expect(skus(searchProducts(catalogue, 'pendant'))).toEqual(['SKUPDG00007']);
  });

  it('never matches fallback metal purity/colour, only verified specs', () => {
    expect(searchProducts(catalogue, 'yellow gold')).toHaveLength(0);
    expect(searchProducts(catalogue, '18k')).toHaveLength(0);
    const verified = product('SKUX0001', 'Royal Studio Signature Bracelet — Design X0001', 'Bracelets', {
      specificationVerified: true,
      metalColor: 'ROSE_GOLD',
      metalPurity: '14K',
    });
    expect(skus(searchProducts([...catalogue, verified], 'rose gold'))).toEqual(['SKUX0001']);
    expect(skus(searchProducts([...catalogue, verified], '14K'))).toEqual(['SKUX0001']);
  });

  it('searches diamond shape and returns nothing for words that are not in the data', () => {
    const emerald = product('SKUX0002', 'Royal Studio Ring — Design X0002', 'Rings', {
      diamondComponents: [{ ...STOREFRONT_PRODUCTS[0]!.diamondComponents[0]!, shape: 'EMERALD' }],
    });
    expect(skus(searchProducts([...catalogue, emerald], 'emerald'))).toEqual(['SKUX0002']);
    expect(searchProducts(catalogue, 'mangalsutra')).toHaveLength(0);
    expect(searchProducts(catalogue, 'solitaire')).toHaveLength(0);
  });

  it('returns everything for an empty query', () => {
    expect(searchProducts(catalogue, '   ')).toHaveLength(catalogue.length);
  });
});

describe('shape and purity helpers', () => {
  it('only lists shapes that ACTIVE products actually contain', () => {
    expect(getAvailableDiamondShapes(catalogue).size).toBe(0);
    const pear = product('SKUX0003', 'Ring', 'Rings', {
      diamondComponents: [{ ...STOREFRONT_PRODUCTS[0]!.diamondComponents[0]!, shape: 'PEAR' }],
    });
    const draftOval = product('SKUX0004', 'Ring', 'Rings', {
      status: 'DRAFT',
      diamondComponents: [{ ...STOREFRONT_PRODUCTS[0]!.diamondComponents[0]!, shape: 'OVAL' }],
    });
    expect(Array.from(getAvailableDiamondShapes([...catalogue, pear, draftOval]))).toEqual(['PEAR']);
  });

  it('ignores fallback purities', () => {
    expect(getVerifiedPurities(catalogue)).toEqual([]);
    const verified = product('SKUX0005', 'Ring', 'Rings', { specificationVerified: true, metalPurity: '22K' });
    expect(getVerifiedPurities([...catalogue, verified])).toEqual(['22K']);
  });
});

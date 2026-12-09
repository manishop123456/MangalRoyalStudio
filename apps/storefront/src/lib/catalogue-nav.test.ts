import { describe, expect, it } from 'vitest';
import type { JewelleryProductSpec } from '@mrs/shared';
import { linesFor, NAV_CATEGORIES, PRODUCT_LINES, productFolderOf, styleLinksFor } from './catalogue-nav';
import { filterCollection, isCategoryHandle } from './collection-filter';
import { collectionTitleForHandle } from './collection-titles';
import { productImageSources, productThumbnailSources, webpVariantUrl, zoomVariantUrl } from './product-image-sources';

const p = (sku: string, category: string, folder: string) =>
  ({ sku, handle: sku.toLowerCase(), title: sku, category, imageUrl: `/api/public/product-images/${folder}/${sku}/${sku}_p01_r1c1.png`, diamondComponents: [] }) as unknown as JewelleryProductSpec;

const catalogue = [
  p('SKUDRG00038', 'Rings', 'WOMEN_RINGS'),
  p('SKUDRG00033', 'Rings', 'MEN_RING'),
  p('SKURIGO0909', 'Rings', 'ITALIAN_RINGS'),
  p('SKUDTG00001', 'Earrings', 'EARING'),
  p('SKUDNG00001', 'Necklaces', 'FULL_SET'),
];
const q = (handle: string) => ({ handle, categories: [], shape: 'ALL', purity: 'ALL', sort: 'featured' as const });

describe('product lines (backend folders) in nav and collections', () => {
  it('reads the folder from the image URL', () => {
    expect(productFolderOf(catalogue[1]!)).toBe('MEN_RING');
    expect(productFolderOf({ imageUrl: 'https://cdn.example/x.png' })).toBe('');
  });

  it('a line collection holds exactly the pieces from its folder, and is not treated as a category', () => {
    expect(isCategoryHandle('mens-rings')).toBe(false);
    expect(filterCollection(catalogue, q('mens-rings')).map((x) => x.sku)).toEqual(['SKUDRG00033']);
    expect(filterCollection(catalogue, q('rings'))).toHaveLength(3);
    expect(filterCollection(catalogue, q('all'))).toHaveLength(5);
    expect(collectionTitleForHandle('italian-style-rings')).toBe('Italian-Style Rings');
  });

  it('lists lines under their category and drops empty lines once the catalogue has loaded', () => {
    const rings = NAV_CATEGORIES.find((c) => c.handle === 'rings')!;
    const pendants = NAV_CATEGORIES.find((c) => c.handle === 'pendants')!;
    expect(linesFor(rings, catalogue).map((l) => l.href)).toEqual([
      '/collections/womens-rings',
      '/collections/mens-rings',
      '/collections/italian-style-rings',
    ]);
    expect(linesFor(pendants, catalogue)).toEqual([]); // no pendant pieces in this catalogue
    expect(linesFor(pendants, []).length).toBe(PRODUCT_LINES.filter((l) => l.parent === 'pendants').length); // before load
    expect(styleLinksFor(rings, catalogue).map((l) => l.label)).toContain("Men's Rings");
  });
});

describe('lightbox zoom variant', () => {
  it('maps a studio PNG to its _zoom.webp and leaves anything else alone', () => {
    expect(zoomVariantUrl('/api/public/product-images/WOMEN_RINGS/SKUDRG00038/SKUDRG00038_p01_r1c1.png')).toBe(
      '/api/public/product-images/WOMEN_RINGS/SKUDRG00038/SKUDRG00038_p01_r1c1_zoom.webp'
    );
    expect(zoomVariantUrl('https://i1dtfi-iv.myshopify.com/cdn/shop/files/a.png')).toBeNull();
    expect(zoomVariantUrl('/api/public/product-images/X/Y/Y_p01_zoom.webp')).toBeNull();
    expect(zoomVariantUrl('data:image/svg+xml;charset=utf-8,x')).toBeNull();
  });
});

describe('gallery high-DPI sources', () => {
  it('serves the studio .webp as 1x and its _zoom.webp as 2x, without sizes', () => {
    const png = '/api/public/product-images/BRACLET/SKUBGG00002/SKUBGG00002_p01_r1c1.png';
    expect(productImageSources(png, '100vw')).toEqual({
      srcSet:
        '/api/public/product-images/BRACLET/SKUBGG00002/SKUBGG00002_p01_r1c1.webp 1x, ' +
        '/api/public/product-images/BRACLET/SKUBGG00002/SKUBGG00002_p01_r1c1_zoom.webp 2x',
    });
  });
  it('maps a studio PNG to its same-size .webp and leaves anything else alone', () => {
    expect(webpVariantUrl('/api/public/product-images/X/Y/Y_p01.png?v=2')).toBe('/api/public/product-images/X/Y/Y_p01.webp?v=2');
    expect(webpVariantUrl('https://i1dtfi-iv.myshopify.com/cdn/shop/files/a.png')).toBeNull();
    expect(webpVariantUrl('/api/public/product-images/X/Y/Y_p01_zoom.webp')).toBeNull();
  });
  it('keeps the width srcSet for Shopify images and nothing for other URLs', () => {
    const cdn = 'https://i1dtfi-iv.myshopify.com/cdn/shop/files/a.png';
    const shopify = productImageSources(cdn, '50vw', [400]);
    expect(shopify.sizes).toBe('50vw');
    expect(shopify.srcSet).toMatch(/width=400 400w$/);
    expect(productImageSources('data:image/svg+xml;charset=utf-8,x', '50vw')).toEqual({});
  });
});

describe('thumbnail sources', () => {
  it('serves the studio .webp alone, never the 1800px _zoom.webp', () => {
    const png = '/api/public/product-images/BRACLET/SKUBGG00002/SKUBGG00002_p01_r1c1.png';
    expect(productThumbnailSources(png, '84px')).toEqual({
      srcSet: '/api/public/product-images/BRACLET/SKUBGG00002/SKUBGG00002_p01_r1c1.webp 1x',
    });
  });
  it('gives Shopify images a small width srcSet and other URLs nothing', () => {
    const shopify = productThumbnailSources('https://i1dtfi-iv.myshopify.com/cdn/shop/files/a.png', '76px');
    expect(shopify.sizes).toBe('76px');
    expect(shopify.srcSet).toMatch(/width=100 100w, .*width=200 200w$/);
    expect(productThumbnailSources('', '44px')).toEqual({});
  });
});

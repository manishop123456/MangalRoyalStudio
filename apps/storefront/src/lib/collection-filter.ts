import type { JewelleryProductSpec } from '@mrs/shared';
import { categoryHandleOf, NAV_CATEGORIES, productFolderOf, productLineByHandle } from './catalogue-nav';

export const COLLECTION_PAGE_SIZE = 24;

const PRICE_BAND_HANDLES = ['under-15k', '15k-to-25k', '25k-to-50k', '50k-and-above'];
const NON_CATEGORY_HANDLES = ['all', 'best-sellers', ...PRICE_BAND_HANDLES];

export type CollectionSort = 'featured' | 'title-asc' | 'price-asc' | 'price-desc';

export interface CollectionQuery {
  handle: string;
  /** Category handles selected in the filter rail (in addition to a category route handle). */
  categories: string[];
  shape: string; // 'ALL' or a shape code
  purity: string; // 'ALL' or a verified purity
  sort: CollectionSort;
}

export function isCategoryHandle(handle: string): boolean {
  return !NON_CATEGORY_HANDLES.includes(handle) && !productLineByHandle(handle);
}

/** Category handles in effect: the route's own category, or the ?category= selection on all / best-sellers. */
export function effectiveCategories(q: Pick<CollectionQuery, 'handle' | 'categories'>): string[] {
  if (isCategoryHandle(q.handle)) return [q.handle];
  return q.categories;
}

export function parseCategoryParam(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const known = new Set(NAV_CATEGORIES.map((c) => c.handle));
  return Array.from(new Set(raw.toLowerCase().split(',').map((s) => s.trim()))).filter((h) => known.has(h));
}

const isPor = (p: JewelleryProductSpec) => Boolean(p.priceOnRequest ?? p.priceBreakup?.priceOnRequest);

/** Products in the collection before facet filters (route handle only). */
export function baseCollection(products: readonly JewelleryProductSpec[], handle: string): JewelleryProductSpec[] {
  const line = productLineByHandle(handle);
  return products.filter((p) => {
    // Product-line sub-collection (e.g. /collections/mens-rings): pieces photographed in that backend folder.
    if (line && productFolderOf(p) !== line.folder) return false;
    if (handle === 'best-sellers' && !p.isFeaturedBestseller) return false;
    // Price bands only exist when prices are live (they redirect to /collections/all in enquiry mode).
    if (isPor(p) && PRICE_BAND_HANDLES.includes(handle)) return false;
    const pr = Number(p.currentShopifyPriceInr);
    if (handle === 'under-15k' && pr >= 15000) return false;
    if (handle === '15k-to-25k' && (pr < 15000 || pr > 25000)) return false;
    if (handle === '25k-to-50k' && (pr < 25000 || pr > 50000)) return false;
    if (handle === '50k-and-above' && pr < 50000) return false;
    return true;
  });
}

export function filterCollection(products: readonly JewelleryProductSpec[], q: CollectionQuery): JewelleryProductSpec[] {
  const cats = effectiveCategories(q);
  const list = baseCollection(products, q.handle).filter((p) => {
    if (cats.length > 0 && !cats.includes(categoryHandleOf(p))) return false;
    if (q.purity !== 'ALL' && !(p.specificationVerified === true && p.metalPurity === q.purity)) return false;
    if (q.shape !== 'ALL' && !p.diamondComponents.some((d) => String(d.shape).toUpperCase() === q.shape)) return false;
    return true;
  });

  if (q.sort === 'price-asc') {
    // "Price on request" items have no numeric price: always list them after priced pieces.
    list.sort(
      (a, b) => Number(isPor(a)) - Number(isPor(b)) || Number(a.currentShopifyPriceInr) - Number(b.currentShopifyPriceInr)
    );
  } else if (q.sort === 'price-desc') {
    list.sort(
      (a, b) => Number(isPor(a)) - Number(isPor(b)) || Number(b.currentShopifyPriceInr) - Number(a.currentShopifyPriceInr)
    );
  } else if (q.sort === 'title-asc') {
    list.sort((a, b) => a.title.localeCompare(b.title));
  }
  return list;
}

import { resolveProductImageUrl, type JewelleryProductSpec } from '@mrs/shared';
import { API_ORIGIN } from './storefront-data';
import { APPOINTMENT_HREF, CUSTOMIZE_HREF, STORE_MAPS_HREF } from './site-links';
import { getAvailableDiamondShapes } from './storefront-helpers';
import { DIAMOND_SHAPES, shapeCollectionHref } from './diamond-shapes';

/**
 * Shop categories shown in the header, mega menu, mobile drawer, homepage tiles and footer.
 * Only categories that currently have ACTIVE pieces belong here (Bangles and Antique are empty and are left out
 * until they have stock). `category` must equal JewelleryProductSpec.category.
 *
 * `tileImage` is the primary photograph of the category's tile SKU (see CATEGORY_TILE_SKU_BY_HANDLE). It is
 * rendered in the server HTML so tiles never flash a placeholder; once the catalogue loads, the image is
 * re-resolved from the live product so a deactivated SKU is never shown.
 */
export interface NavCategory {
  label: string;
  handle: string;
  category: string;
  tileSku: string;
  tileImage: string;
}

export const NAV_CATEGORIES: NavCategory[] = [
  {
    label: 'Rings',
    handle: 'rings',
    category: 'Rings',
    tileSku: 'SKUDRG00038',
    tileImage: '/api/public/product-images/WOMEN_RINGS/SKUDRG00038/SKUDRG00038_p01_r1c1.png',
  },
  {
    label: 'Earrings',
    handle: 'earrings',
    category: 'Earrings',
    tileSku: 'SKUDTG00022',
    tileImage: '/api/public/product-images/EARING/SKUDTG00022/SKUDTG00022_p01_r1c1.png',
  },
  {
    label: 'Bracelets',
    handle: 'bracelets',
    category: 'Bracelets',
    tileSku: 'SKUBRG00271',
    tileImage: '/api/public/product-images/BRACLET/SKUBRG00271/SKUBRG00271_p01_r1c1.png',
  },
  {
    label: 'Necklaces',
    handle: 'necklaces',
    category: 'Necklaces',
    tileSku: 'SKUDNG00003',
    tileImage: '/api/public/product-images/FULL_SET/SKUDNG00003/SKUDNG00003_p01_r1c1.png',
  },
  {
    label: 'Pendants',
    handle: 'pendants',
    category: 'Pendants',
    tileSku: 'SKUDTG00149',
    tileImage: '/api/public/product-images/SET_2_0/SKUDTG00149/SKUDTG00149_p01_r1c1.png',
  },
];

/**
 * Product lines: the studio's backend catalogue folders, shown as sub-collections of a shop category.
 * A product's line is the folder its photographs live in (/product-images/<FOLDER>/...), which is how the
 * catalogue was supplied. Labels follow the live product titles ("Royal Studio Men's Ring — …").
 * Folders with no products (ITALIAN_FULL_SET, DIAMOND, GOLDCOIN: unnamed photographs, no SKUs) are not lines.
 * EARING and BRACLET are not listed: each is the whole of its category (Earrings, Bracelets).
 */
export interface ProductLine {
  label: string;
  handle: string;
  /** NavCategory.handle this line belongs to. */
  parent: string;
  folder: string;
}

export const PRODUCT_LINES: ProductLine[] = [
  { label: "Women's Rings", handle: 'womens-rings', parent: 'rings', folder: 'WOMEN_RINGS' },
  { label: "Men's Rings", handle: 'mens-rings', parent: 'rings', folder: 'MEN_RING' },
  { label: 'Italian-Style Rings', handle: 'italian-style-rings', parent: 'rings', folder: 'ITALIAN_RINGS' },
  { label: 'Bridal Jewellery Sets', handle: 'bridal-sets', parent: 'necklaces', folder: 'FULL_SET' },
  { label: 'Statement Jewellery Sets', handle: 'statement-sets', parent: 'pendants', folder: 'SET_2_0' },
  { label: 'Pendant Jewellery Sets', handle: 'pendant-sets', parent: 'pendants', folder: 'SET_2_0_PENDENT' },
];

export function productLineByHandle(handle: string): ProductLine | undefined {
  return PRODUCT_LINES.find((l) => l.handle === handle);
}

/** Backend folder of a product's photographs, e.g. "WOMEN_RINGS"; '' when it has no studio photograph. */
export function productFolderOf(product: Pick<JewelleryProductSpec, 'imageUrl'>): string {
  const m = /\/product-images\/([A-Za-z0-9_-]+)\//.exec(product.imageUrl || '');
  return m ? m[1]! : '';
}

/**
 * Lines of a category. Before the catalogue has loaded every configured line is listed (same rule as
 * visibleCategories); once loaded, lines with no ACTIVE pieces drop out.
 */
export function linesFor(cat: NavCategory, products: readonly JewelleryProductSpec[]): MenuLink[] {
  return PRODUCT_LINES.filter((l) => l.parent === cat.handle)
    .map((l) => ({
      label: l.label,
      href: `/collections/${l.handle}`,
      count: products.filter((p) => productFolderOf(p) === l.folder).length || undefined,
    }))
    .filter((l) => products.length === 0 || l.count);
}

/** Desktop mega-menu columns show at most this many links; the rest sit behind "See more". */
export const MEGA_COLUMN_VISIBLE = 5;

export const STUDIO_LINKS:{ label: string; href: string; external?: boolean }[] = [
  { label: 'Book a Consultation', href: APPOINTMENT_HREF },
  { label: 'Customize', href: CUSTOMIZE_HREF },
  { label: 'Visit Store', href: STORE_MAPS_HREF, external: true },
  { label: 'Care Guide', href: '/pages/care-guide' },
];

export function categoryHandleOf(product: JewelleryProductSpec): string {
  return product.category.toLowerCase().replace(/\s+/g, '-');
}

/** Number of ACTIVE pieces per category handle. */
export function countByCategory(products: readonly JewelleryProductSpec[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of products) {
    const h = categoryHandleOf(p);
    counts.set(h, (counts.get(h) || 0) + 1);
  }
  return counts;
}

/**
 * Categories to show. Before the catalogue has loaded every configured category is shown (they all had stock
 * when configured, and hiding-then-showing would shift the layout); once loaded, empty ones drop out.
 */
export function visibleCategories(
  products: readonly JewelleryProductSpec[],
  loaded: boolean
): NavCategory[] {
  if (!loaded || products.length === 0) return NAV_CATEGORIES;
  const counts = countByCategory(products);
  return NAV_CATEGORIES.filter((c) => (counts.get(c.handle) || 0) > 0);
}

/** Tile / promo photograph for a category: the configured SKU if it is still ACTIVE, else the first piece. */
export function categoryTileImage(cat: NavCategory, products: readonly JewelleryProductSpec[]): string {
  if (products.length === 0) return resolveProductImageUrl(cat.tileImage, API_ORIGIN);
  const tile =
    products.find((p) => p.sku === cat.tileSku && p.imageUrl) ||
    products.find((p) => categoryHandleOf(p) === cat.handle && p.imageUrl);
  return tile ? resolveProductImageUrl(tile.imageUrl, API_ORIGIN) : resolveProductImageUrl(cat.tileImage, API_ORIGIN);
}

export interface MenuLink {
  label: string;
  href: string;
  count?: number;
  external?: boolean;
}

/** A bestsellers link is only offered once a category has at least this many bestsellers. */
export const BESTSELLER_LINK_MIN = 4;
/** A dropdown (desktop panel or drawer accordion) is only offered when it would show at least this many links. */
export const MIN_DROPDOWN_LINKS = 3;

/** "Shop by style" links built only from real data: the category itself and its bestsellers (if enough). */
export function styleLinksFor(cat: NavCategory, products: readonly JewelleryProductSpec[]): MenuLink[] {
  const inCat = products.filter((p) => categoryHandleOf(p) === cat.handle);
  const links: MenuLink[] = [
    { label: `All ${cat.label}`, href: `/collections/${cat.handle}`, count: inCat.length || undefined },
    ...linesFor(cat, products),
  ];
  const best = inCat.filter((p) => p.isFeaturedBestseller).length;
  if (best >= BESTSELLER_LINK_MIN) {
    links.push({ label: `${cat.label} Bestsellers`, href: `/collections/best-sellers?category=${cat.handle}`, count: best });
  }
  links.push({ label: 'All Jewellery', href: '/collections/all' });
  return links;
}

/** "Shop by shape" links: only shapes that ACTIVE pieces in this category contain. Empty when there is no data. */
export function shapeLinksFor(cat: NavCategory, products: readonly JewelleryProductSpec[]): MenuLink[] {
  const available = getAvailableDiamondShapes(products.filter((p) => categoryHandleOf(p) === cat.handle));
  return DIAMOND_SHAPES.filter((s) => available.has(s.code)).map((s) => ({
    label: s.name,
    href: `${shapeCollectionHref(s.code).replace('/collections/all', `/collections/${cat.handle}`)}`,
  }));
}

/** Links a desktop mega-menu panel would show (style + shape + studio). Below MIN_DROPDOWN_LINKS: plain nav link. */
export function megaPanelLinkCount(cat: NavCategory, products: readonly JewelleryProductSpec[]): number {
  return styleLinksFor(cat, products).length + shapeLinksFor(cat, products).length + STUDIO_LINKS.length;
}

/** Links a mobile drawer accordion would show (style + shape). Below MIN_DROPDOWN_LINKS: plain drawer link. */
export function drawerLinkCount(cat: NavCategory, products: readonly JewelleryProductSpec[]): number {
  return styleLinksFor(cat, products).length + shapeLinksFor(cat, products).length;
}

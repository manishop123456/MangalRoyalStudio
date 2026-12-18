import type {
  CustomizationQuoteBreakdownLine,
  CustomizationSelectionSnapshotItem,
  JewelleryProductSpec,
} from '@mrs/shared';

export interface StorefrontCartItem {
  id: string;
  sku: string;
  handle: string;
  title: string;
  imageUrl: string;
  quantity: number;
  unitPriceInr: number;
  metalPurity: string;
  metalColor: string;
  ringSize: string;
  selections?: Record<string, string>;
  selectionSnapshot?: CustomizationSelectionSnapshotItem[];
  breakdownLines?: CustomizationQuoteBreakdownLine[];
  customerDesignId?: string;
}

export function buildCartItemId(params: {
  sku: string;
  metalPurity: string;
  metalColor: string;
  ringSize: string;
  selections?: Record<string, string>;
}): string {
  const selectionSig = params.selections
    ? `::${JSON.stringify(Object.entries(params.selections).sort(([a], [b]) => a.localeCompare(b)))}`
    : '';
  return `${params.sku}-${params.metalPurity}-${params.metalColor}-${params.ringSize}${selectionSig}`;
}

export function addItemToCart(
  cart: StorefrontCartItem[],
  product: JewelleryProductSpec,
  options?: {
    quantity?: number;
    metalPurity?: string;
    metalColor?: string;
    ringSize?: string;
    unitPriceInr?: number;
    fallbackImageUrl?: string;
    selections?: Record<string, string>;
    selectionSnapshot?: CustomizationSelectionSnapshotItem[];
    breakdownLines?: CustomizationQuoteBreakdownLine[];
    customerDesignId?: string;
  }
): StorefrontCartItem[] {
  const qty = Math.max(1, Math.floor(options?.quantity || 1));
  const purity = options?.metalPurity || product.metalPurity;
  const color = options?.metalColor || product.metalColor.replace('_', ' ');
  const ringSize = options?.ringSize || product.ringSize || '12';
  const isPriceOnRequest = Boolean(
    !options?.selections && (product.priceOnRequest || product.priceBreakup?.priceOnRequest)
  );
  if (isPriceOnRequest && !options?.unitPriceInr) {
    return cart;
  }
  const authoritativePrice = Number(
    product.priceBreakup?.finalProposedPriceInr ||
      product.effectivePriceInr ||
      product.currentShopifyPriceInr
  );
  const unitPrice = options?.unitPriceInr ?? authoritativePrice;
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
    return cart;
  }
  const itemId = buildCartItemId({
    sku: product.sku,
    metalPurity: purity,
    metalColor: color,
    ringSize,
    selections: options?.selections,
  });

  const existingIdx = cart.findIndex((c) => c.id === itemId);
  if (existingIdx >= 0) {
    return cart.map((item, idx) =>
      idx === existingIdx
        ? { ...item, quantity: item.quantity + qty, unitPriceInr: unitPrice }
        : item
    );
  }

  return [
    ...cart,
    {
      id: itemId,
      sku: product.sku,
      handle: product.handle,
      title: product.title,
      imageUrl: product.imageUrl || options?.fallbackImageUrl || '',
      quantity: qty,
      unitPriceInr: unitPrice,
      metalPurity: purity,
      metalColor: color,
      ringSize,
      selections: options?.selections,
      selectionSnapshot: options?.selectionSnapshot,
      breakdownLines: options?.breakdownLines,
      customerDesignId: options?.customerDesignId,
    },
  ];
}

export function updateCartItemQuantity(
  cart: StorefrontCartItem[],
  id: string,
  qty: number
): StorefrontCartItem[] {
  if (qty <= 0) {
    return cart.filter((item) => item.id !== id);
  }
  return cart.map((item) => (item.id === id ? { ...item, quantity: Math.floor(qty) } : item));
}

export function parseStoredCart(raw: string | null): StorefrontCartItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StorefrontCartItem =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.sku === 'string' &&
        typeof item.handle === 'string' &&
        typeof item.title === 'string' &&
        typeof item.quantity === 'number' &&
        Number.isFinite(item.quantity) &&
        item.quantity > 0 &&
        typeof item.unitPriceInr === 'number' &&
        Number.isFinite(item.unitPriceInr) &&
        item.unitPriceInr >= 0
    );
  } catch {
    return [];
  }
}

export function toggleWishlistHandle(handles: string[], handle: string): string[] {
  const normalized = handle.trim();
  if (!normalized) return handles;
  if (handles.includes(normalized)) {
    return handles.filter((h) => h !== normalized);
  }
  return Array.from(new Set([...handles, normalized]));
}

export function filterAndSortProducts(
  products: JewelleryProductSpec[],
  options: {
    collectionHandle?: string;
    purity?: string;
    shape?: string;
    sortBy?: string;
    searchQuery?: string;
  }
): JewelleryProductSpec[] {
  const handle = (options.collectionHandle || 'all').toLowerCase();
  const purity = options.purity || 'ALL';
  const shape = (options.shape || 'ALL').toUpperCase();
  const q = (options.searchQuery || '').trim();
  const source = q ? searchProducts(products, q) : products;

  const list = source.filter((p) => {
    if (handle === 'best-sellers' && !p.isFeaturedBestseller) return false;
    const isPor = Boolean(p.priceOnRequest ?? p.priceBreakup?.priceOnRequest);
    if (isPor && ['under-15k', '15k-to-25k', '25k-to-50k', '50k-and-above'].includes(handle)) return false;
    if (handle === 'under-15k' && Number(p.currentShopifyPriceInr) >= 15000) return false;
    if (handle === '15k-to-25k') {
      const pr = Number(p.currentShopifyPriceInr);
      if (pr < 15000 || pr > 25000) return false;
    }
    if (handle === '25k-to-50k') {
      const pr = Number(p.currentShopifyPriceInr);
      if (pr < 25000 || pr > 50000) return false;
    }
    if (handle === '50k-and-above' && Number(p.currentShopifyPriceInr) < 50000) return false;
    if (
      !['all', 'best-sellers', 'under-15k', '15k-to-25k', '25k-to-50k', '50k-and-above'].includes(
        handle
      )
    ) {
      if (p.category.toLowerCase().replace(/\s+/g, '-') !== handle) return false;
    }

    if (purity !== 'ALL' && p.metalPurity !== purity) return false;
    if (shape !== 'ALL' && !p.diamondComponents.some((d) => d.shape.toUpperCase() === shape)) {
      return false;
    }

    return true;
  });

  if (options.sortBy === 'price-asc') {
    list.sort((a, b) => Number(a.currentShopifyPriceInr) - Number(b.currentShopifyPriceInr));
  } else if (options.sortBy === 'price-desc') {
    list.sort((a, b) => Number(b.currentShopifyPriceInr) - Number(a.currentShopifyPriceInr));
  } else if (options.sortBy === 'title-asc') {
    list.sort((a, b) => a.title.localeCompare(b.title));
  }
  return list;
}

/** Diamond shapes (upper-case codes) that at least one of the given products actually contains. */
export function getAvailableDiamondShapes(products: readonly JewelleryProductSpec[]): Set<string> {
  const shapes = new Set<string>();
  for (const p of products) {
    if (p.status && p.status !== 'ACTIVE') continue;
    for (const d of p.diamondComponents || []) {
      if (d.shape) shapes.add(String(d.shape).toUpperCase());
    }
  }
  return shapes;
}

/** Metal purities backed by a real stored specification (fallback "18K" values are ignored). */
export function getVerifiedPurities(products: readonly JewelleryProductSpec[]): string[] {
  const purities = new Set<string>();
  for (const p of products) {
    if (p.specificationVerified === true && p.metalPurity) purities.add(p.metalPurity);
  }
  return Array.from(purities).sort();
}

/**
 * Query words that describe the whole catalogue: every Mangal Royal Studio piece is IGI-certified lab-grown
 * diamond jewellery, so these words match everything (and are ignored when combined with other words,
 * e.g. "diamond ring" behaves like "ring").
 */
const CATALOGUE_WIDE_WORDS = new Set(['diamond', 'lab', 'grown', 'labgrown', 'igi', 'certified', 'jewellery', 'jewelry']);

const METAL_COLOR_WORDS: Record<string, string> = {
  YELLOW_GOLD: 'yellow gold',
  ROSE_GOLD: 'rose gold',
  WHITE_GOLD: 'white gold',
  TWO_TONE: 'two tone',
  PLATINUM: 'platinum',
  SILVER: 'silver',
};

/** Lower-case, split on anything that is not a letter/digit, and singularise simple English plurals. */
function normaliseWord(word: string): string {
  const w = word.toLowerCase();
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

function tokenise(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(normaliseWord);
}

function productSearchTokens(p: JewelleryProductSpec): { words: Set<string>; skus: string[] } {
  const parts: string[] = [p.title, p.category];
  // Metal purity / colour are only searchable when they are real data, never the "18K / YELLOW_GOLD" fallback.
  if (p.specificationVerified === true) {
    parts.push(p.metalPurity, METAL_COLOR_WORDS[p.metalColor] || '');
  }
  for (const d of p.diamondComponents || []) {
    parts.push(String(d.shape || ''), String(d.colorGrade || ''), String(d.clarityGrade || ''));
  }
  const sku = p.sku.toLowerCase();
  return { words: new Set(tokenise(parts.join(' '))), skus: [sku, sku.replace(/^sku/, '')] };
}

/**
 * Whole-word catalogue search across title, category, SKU, verified metal purity/colour and diamond
 * shape/colour/clarity. Every query word must match (AND). "ring"/"rings" match rings but not "earrings";
 * SKU fragments (e.g. "DRG00038") match by substring; catalogue-wide words such as "diamond" or
 * "lab grown" match every product.
 */
export function searchProducts(
  products: readonly JewelleryProductSpec[],
  rawQuery: string
): JewelleryProductSpec[] {
  const queryWords = tokenise(rawQuery);
  if (queryWords.length === 0) return [...products];
  const specific = queryWords.filter((w) => !CATALOGUE_WIDE_WORDS.has(w));
  if (specific.length === 0) return [...products];
  const wholeQuery = rawQuery.trim().toLowerCase();

  return products.filter((p) => {
    // A full or partial SKU typed as-is (e.g. "MRS-EAR-2001", "skudrg00038").
    if (wholeQuery.length >= 4 && /\d/.test(wholeQuery) && p.sku.toLowerCase().includes(wholeQuery)) return true;
    const { words, skus } = productSearchTokens(p);
    return specific.every(
      (q) =>
        words.has(q) ||
        (q.length >= 4 && Array.from(words).some((w) => w.startsWith(q))) ||
        (q.length >= 4 && /\d/.test(q) && skus.some((s) => s.includes(q)))
    );
  });
}

export function paginateItems<T>(
  items: T[],
  page: number,
  pageSize: number
): { items: T[]; totalPages: number; currentPage: number } {
  const safeSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  return {
    items: items.slice((currentPage - 1) * safeSize, currentPage * safeSize),
    totalPages,
    currentPage,
  };
}

export function validateCheckoutInput(input: {
  fullName: string;
  email: string;
  phone: string;
  line1: string;
  line2?: string;
  city: string;
  stateName: string;
  pincode: string;
  itemCount: number;
}): { ok: true } | { ok: false; message: string } {
  if (input.itemCount <= 0) {
    return { ok: false, message: 'Your shopping bag is empty.' };
  }
  if (!input.fullName.trim()) {
    return { ok: false, message: 'Full name is required for insured jewellery delivery.' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
    return { ok: false, message: 'Please enter a valid email address.' };
  }
  if (!/^\+?[0-9\s-]{8,15}$/.test(input.phone.trim())) {
    return { ok: false, message: 'Please enter a valid contact phone number.' };
  }
  if (!input.line1.trim() || !input.city.trim() || !input.stateName.trim()) {
    return { ok: false, message: 'Complete street address, city, and state are required.' };
  }
  // The courier accepts at most 50 characters on each address line.
  if (input.line1.trim().length > 50) {
    return { ok: false, message: 'Address line 1 must be 50 characters or fewer. Please shorten it or move part of it to line 2.' };
  }
  if ((input.line2 ?? '').trim().length > 50) {
    return { ok: false, message: 'Address line 2 must be 50 characters or fewer.' };
  }
  if (!/^[0-9]{6}$/.test(input.pincode.trim())) {
    return { ok: false, message: 'Please enter a valid 6-digit Indian PIN code.' };
  }
  return { ok: true };
}

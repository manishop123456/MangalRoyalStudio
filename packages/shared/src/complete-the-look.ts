/**
 * "Complete the look": 2-3 real pieces from the catalogue that go with the one being viewed.
 * Pure logic over existing product fields (no AI call): different category (a ring pairs with earrings or a
 * pendant, not another ring), same metal colour and karat, similar stones, a comparable price, and in stock.
 * Deterministic: the same catalogue always gives the same answer.
 */
import { METAL_COLOUR_HIDDEN_SKUS, STONE_SHAPE_HIDDEN_SKUS, metalColourLabel } from './product-page.js';

export interface LookProduct {
  sku: string;
  category: string;
  status?: string;
  collections?: Array<string | { handle?: string; id?: string }> | null;
  metalPurity?: string | null;
  metalColor?: string | null;
  /** False = the colour is an API placeholder (the workbook did not state one): never match on it. */
  metalColorStated?: boolean;
  specificationVerified?: boolean;
  priceOnRequest?: boolean;
  inventoryQuantity?: number;
  stockReserved?: boolean;
  currentShopifyPriceInr?: string | number | null;
  effectivePriceInr?: string | number | null;
  diamondComponents?: Array<{ shape?: string | null; totalCaratWeight?: string | number | null }> | null;
}

/** Which categories sit well next to each other (first = best partner). */
const PARTNERS: Record<string, string[]> = {
  rings: ['earrings', 'pendants', 'bracelets', 'necklaces'],
  earrings: ['pendants', 'necklaces', 'rings', 'bracelets'],
  pendants: ['earrings', 'rings', 'bracelets', 'necklaces'],
  necklaces: ['earrings', 'rings', 'bracelets', 'pendants'],
  bracelets: ['rings', 'earrings', 'pendants', 'necklaces'],
};

const price = (p: LookProduct): number => {
  const v = Number(p.effectivePriceInr ?? p.currentShopifyPriceInr ?? 0);
  return Number.isFinite(v) ? v : 0;
};

const collectionKeys = (p: LookProduct): string[] =>
  (p.collections ?? []).map((c) => (typeof c === 'string' ? c : c.handle || c.id || '')).filter(Boolean);

/** Only data the product page itself is allowed to show may influence the match. */
function trustedColour(p: LookProduct): string | null {
  if (!p.specificationVerified || p.metalColorStated !== true || METAL_COLOUR_HIDDEN_SKUS.has(p.sku)) return null;
  return metalColourLabel(p.metalColor);
}
function trustedShapes(p: LookProduct): Set<string> {
  if (!p.specificationVerified || STONE_SHAPE_HIDDEN_SKUS.has(p.sku)) return new Set();
  return new Set(
    (p.diamondComponents ?? [])
      .filter((d) => Number(d.totalCaratWeight || 0) > 0 && d.shape && d.shape !== 'OTHER')
      .map((d) => String(d.shape))
  );
}

export function isAvailableToBuy(p: LookProduct): boolean {
  return (
    (p.status === undefined || p.status === 'ACTIVE') &&
    p.priceOnRequest !== true &&
    price(p) > 0 &&
    Number(p.inventoryQuantity ?? 0) > 0
  );
}

export function completeTheLook<T extends LookProduct>(current: T, catalogue: readonly T[], max = 3): T[] {
  const cat = current.category.trim().toLowerCase();
  const partners = PARTNERS[cat] ?? [];
  const colour = trustedColour(current);
  const shapes = trustedShapes(current);
  const base = price(current);
  const keys = new Set(collectionKeys(current));

  const scored = catalogue
    .filter((p) => p.sku !== current.sku && isAvailableToBuy(p) && p.category.trim().toLowerCase() !== cat)
    .map((p) => {
      const pc = p.category.trim().toLowerCase();
      const rank = partners.indexOf(pc);
      let score = rank >= 0 ? 6 - rank : 0;
      const otherColour = trustedColour(p);
      if (colour && otherColour && colour === otherColour) score += 4;
      if (current.metalPurity && p.metalPurity && current.specificationVerified && p.specificationVerified && current.metalPurity === p.metalPurity) score += 1;
      if ([...trustedShapes(p)].some((s) => shapes.has(s))) score += 1;
      if (collectionKeys(p).some((k) => keys.has(k))) score += 3;
      if (base > 0) {
        const ratio = price(p) / base;
        if (ratio >= 0.5 && ratio <= 2) score += 2;
        else if (ratio >= 0.25 && ratio <= 4) score += 1;
      }
      return { p, score, price: price(p) };
    })
    // the same rule every time: best score, then the closer price, then SKU
    .sort((a, b) => b.score - a.score || Math.abs(a.price - base) - Math.abs(b.price - base) || a.p.sku.localeCompare(b.p.sku));

  // One piece per category first, so the look is a set (earrings + pendant) and not three pairs of earrings.
  const out: T[] = [];
  const seen = new Set<string>();
  for (const s of scored) {
    const c = s.p.category.trim().toLowerCase();
    if (seen.has(c)) continue;
    seen.add(c);
    out.push(s.p);
    if (out.length === max) return out;
  }
  for (const s of scored) {
    if (out.length === max) break;
    if (!out.includes(s.p)) out.push(s.p);
  }
  return out;
}

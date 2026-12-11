import type { JewelleryProductSpec, MetalPurity } from '@mrs/shared';

type DiamondFacts = Pick<JewelleryProductSpec, 'diamondComponents' | 'pricingSpec' | 'priceBreakup'>;

const positive = (v: string | number | null | undefined): boolean => Number(v || 0) > 0;

/**
 * True only when the piece actually carries diamonds (> 0 ct). Plain-gold pieces (e.g. the Italian rings and
 * bands) have no diamonds, so they must not claim IGI certification. When the studio workbook spec is linked,
 * its total carat is authoritative (the Specifications table uses the same rule); otherwise the catalogue's
 * diamond components and the price breakup decide.
 */
export function pieceHasDiamonds(product: DiamondFacts): boolean {
  const specCt = product.pricingSpec?.diamondTotalCarat;
  if (specCt !== undefined && specCt !== null && String(specCt).trim() !== '') return positive(specCt);
  if ((product.diamondComponents ?? []).some((c) => positive(c.totalCaratWeight))) return true;
  const b = product.priceBreakup;
  return Boolean(b && (positive(b.totalDiamondCarats) || positive(b.totalDiamondValueInr)));
}

/** "18K" -> "18K gold", "950_PLATINUM" -> "950 platinum", "925_SILVER" -> "925 silver". */
export function metalLabel(purity: MetalPurity | string | null | undefined): string {
  const p = String(purity ?? '').trim();
  if (/^\d{2}K$/i.test(p)) return `${p.toUpperCase()} gold`;
  const m = /^(\d{3})_(PLATINUM|SILVER)$/i.exec(p);
  if (m) return `${m[1]} ${m[2].toLowerCase()}`;
  return 'gold';
}

/** The PDP eyebrow line above the title. */
export function productEyebrow(hasDiamonds: boolean, purity: MetalPurity | string | null | undefined): string {
  return hasDiamonds ? 'IGI-certified lab-grown diamond' : `BIS-hallmarked ${metalLabel(purity)}`;
}

/** Fallback meta description for a product without its own description. */
export function productFallbackDescription(
  title: string,
  hasDiamonds: boolean,
  purity: MetalPurity | string | null | undefined
): string {
  return hasDiamonds
    ? `${title} — IGI-certified lab-grown diamond jewellery in BIS-hallmarked gold by Mangal Royal Studio.`
    : `${title} — BIS-hallmarked ${metalLabel(purity)} jewellery by Mangal Royal Studio.`;
}

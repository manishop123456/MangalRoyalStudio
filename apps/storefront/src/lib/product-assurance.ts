import type { JewelleryProductSpec, MetalPurity } from '@mrs/shared';

type DiamondFacts = Pick<JewelleryProductSpec, 'diamondComponents' | 'pricingSpec' | 'priceBreakup'>;

/** Labs the site can name. Anything else in the record is not shown (no logo / claim we cannot back). */
export type CertLab = 'IGI' | 'SGL' | 'IDT';
const KNOWN_LABS: readonly CertLab[] = ['IGI', 'SGL', 'IDT'];

/**
 * The certifying lab(s) the piece's own record states, in record order, without repeats. Nothing is assumed: a
 * piece whose diamond components carry no lab returns [] and the page names no lab. Several labs are returned
 * only when the record genuinely lists several.
 */
export function certificationLabs(product: Pick<JewelleryProductSpec, 'diamondComponents'>): CertLab[] {
  const out: CertLab[] = [];
  for (const c of product.diamondComponents ?? []) {
    const v = String(c.certification ?? '').trim().toUpperCase() as CertLab;
    if (KNOWN_LABS.includes(v) && !out.includes(v)) out.push(v);
  }
  return out;
}
type AssuranceFacts = DiamondFacts &
  Pick<JewelleryProductSpec, 'specificationVerified' | 'priceOnRequest' | 'metalPurity'>;

const positive = (v: string | number | null | undefined): boolean => Number(v || 0) > 0;

/** Neutral eyebrow for pieces whose specifications are not yet entered. */
export const NEUTRAL_EYEBROW = 'Mangal Royal Studio';

/**
 * A piece's metal and diamond facts are real only when its specification is verified AND it is priced from the
 * approved price list. Price-on-request pieces without workbook data (and held pieces such as SKUPDG00085) carry
 * API placeholder defaults (18K / yellow gold) that are not real data, so nothing may be claimed for them.
 */
export function pieceIsVerified(product: Pick<JewelleryProductSpec, 'specificationVerified' | 'priceOnRequest' | 'priceBreakup'>): boolean {
  const por = product.priceOnRequest ?? product.priceBreakup?.priceOnRequest ?? !product.priceBreakup;
  return product.specificationVerified === true && por === false;
}

/**
 * True only when the piece actually carries diamonds (> 0 ct). When the studio workbook spec is linked, its total
 * carat is authoritative (the Specifications table uses the same rule); otherwise the catalogue's diamond
 * components and the price breakup decide.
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

/** Every diamond piece is certified by one of these labs; the badge names all three (only IGI has an official logo file so far). */
export const CERT_LABS_TEXT = 'IGI · SGL · IDT';

export interface ProductAssurance {
  verified: boolean;
  /** PDP eyebrow line above the title. */
  eyebrow: string;
  /** "BIS Hallmarked" badge. */
  showBis: boolean;
  /** Certifying lab badge(s): only labs the product record states (empty = no lab claim). */
  certLabs: CertLab[];
  /** One "Certified by IGI · SGL · IDT" trust badge: verified pieces that carry diamonds. */
  showLabBadge: boolean;
}

/**
 * What a product page may claim. Unverified: neutral eyebrow, no BIS / IGI. Verified with diamonds: IGI eyebrow,
 * BIS + IGI. Verified plain metal (0 ct): "BIS-hallmarked <karat> gold", BIS only. `purity` is the selected purity
 * (defaults to the product's own).
 */
export function productAssurance(product: AssuranceFacts, purity?: MetalPurity | string | null): ProductAssurance {
  if (!pieceIsVerified(product)) return { verified: false, eyebrow: NEUTRAL_EYEBROW, showBis: false, certLabs: [], showLabBadge: false };
  const diamonds = pieceHasDiamonds(product);
  const labs = diamonds ? certificationLabs(product) : [];
  return {
    verified: true,
    eyebrow: diamonds ? `Lab-grown diamond (${CERT_LABS_TEXT})` : `BIS-hallmarked ${metalLabel(purity ?? product.metalPurity)}`,
    showBis: true,
    certLabs: labs,
    showLabBadge: diamonds,
  };
}

/** Fallback meta description for a product without its own description; same claim rules as the page. */
export function productFallbackDescription(product: AssuranceFacts & { title: string }): string {
  const a = productAssurance(product);
  if (!a.verified) return `${product.title} by Mangal Royal Studio.`;
  return a.showLabBadge
    ? `${product.title} — IGI, SGL & IDT certified lab-grown diamond jewellery in BIS-hallmarked gold by Mangal Royal Studio.`
    : `${product.title} — BIS-hallmarked ${metalLabel(product.metalPurity)} jewellery by Mangal Royal Studio.`;
}

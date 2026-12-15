import { describe, expect, it } from 'vitest';
import {
  metalLabel,
  NEUTRAL_EYEBROW,
  pieceHasDiamonds,
  pieceIsVerified,
  productAssurance,
  productFallbackDescription,
} from './product-assurance';

const comp = (ct: string) => ({ totalCaratWeight: ct }) as never;
const plainBreakup = { priceOnRequest: false, totalDiamondCarats: '0.000', totalDiamondValueInr: '0.00' } as never;
const diamondBreakup = { priceOnRequest: false, totalDiamondCarats: '0.200', totalDiamondValueInr: '5600.00' } as never;

describe('pieceHasDiamonds', () => {
  it('is false for plain gold (no components, 0 diamond value)', () => {
    expect(pieceHasDiamonds({ diamondComponents: [], priceBreakup: plainBreakup })).toBe(false);
  });
  it('is true when a component has carats; ignores 0 ct components', () => {
    expect(pieceHasDiamonds({ diamondComponents: [comp('0.200')] })).toBe(true);
    expect(pieceHasDiamonds({ diamondComponents: [comp('0')] })).toBe(false);
  });
  it('uses the breakup diamond value when components are missing', () => {
    expect(pieceHasDiamonds({ diamondComponents: [], priceBreakup: diamondBreakup })).toBe(true);
  });
  it('treats a linked workbook spec as authoritative', () => {
    expect(pieceHasDiamonds({ diamondComponents: [comp('0.2')], pricingSpec: { diamondTotalCarat: '0' } as never })).toBe(false);
    expect(pieceHasDiamonds({ diamondComponents: [], pricingSpec: { diamondTotalCarat: '0.35' } as never })).toBe(true);
  });
});

describe('pieceIsVerified', () => {
  it('needs a verified specification and an approved price', () => {
    expect(pieceIsVerified({ specificationVerified: true, priceOnRequest: false, priceBreakup: plainBreakup })).toBe(true);
    // Price on request without workbook data.
    expect(pieceIsVerified({ specificationVerified: false, priceOnRequest: true })).toBe(false);
    // Held piece (SKUPDG00085): spec verified but price on request.
    expect(pieceIsVerified({ specificationVerified: true, priceOnRequest: true })).toBe(false);
    // No breakup at all counts as price on request.
    expect(pieceIsVerified({ specificationVerified: true })).toBe(false);
  });
});

describe('productAssurance', () => {
  const base = { diamondComponents: [], metalPurity: '18K' as const };
  it('unverified pieces get a neutral eyebrow and no BIS / IGI, even with a placeholder 18K', () => {
    expect(productAssurance({ ...base, specificationVerified: false, priceOnRequest: true })).toEqual({
      verified: false,
      eyebrow: NEUTRAL_EYEBROW,
      showBis: false,
      certLabs: [],
    });
  });
  it('verified plain gold shows its karat and BIS only', () => {
    const a = productAssurance({ ...base, specificationVerified: true, priceOnRequest: false, priceBreakup: plainBreakup }, '22K');
    expect(a).toEqual({ verified: true, eyebrow: 'BIS-hallmarked 22K gold', showBis: true, certLabs: [] });
  });
  it('verified diamond piece with NO lab on record names no lab (never defaults to IGI)', () => {
    const a = productAssurance({ ...base, specificationVerified: true, priceOnRequest: false, priceBreakup: diamondBreakup });
    expect(a).toEqual({ verified: true, eyebrow: 'Lab-grown diamond', showBis: true, certLabs: [] });
  });
  it('shows the lab the record states: IGI, SGL or IDT, and several only when the record lists several', () => {
    const piece = (...labs: (string | undefined)[]) => ({ ...base, diamondComponents: labs.map((certification) => ({ certification })) as never, specificationVerified: true, priceOnRequest: false, priceBreakup: diamondBreakup });
    expect(productAssurance(piece('SGL')).certLabs).toEqual(['SGL']);
    expect(productAssurance(piece('IDT', 'IDT')).certLabs).toEqual(['IDT']);
    expect(productAssurance(piece('IGI', 'SGL')).certLabs).toEqual(['IGI', 'SGL']);
    expect(productAssurance(piece('SGL')).eyebrow).toBe('SGL-certified lab-grown diamond');
    expect(productAssurance(piece('GIA')).certLabs).toEqual([]);
    expect(productAssurance(piece(undefined)).eyebrow).toBe('Lab-grown diamond');
  });
  it('labels metal by karat', () => {
    expect(metalLabel('18K')).toBe('18K gold');
    expect(metalLabel('950_PLATINUM')).toBe('950 platinum');
    expect(metalLabel('925_SILVER')).toBe('925 silver');
  });
});

describe('productFallbackDescription', () => {
  const base = { title: 'Piece', diamondComponents: [], metalPurity: '18K' as const };
  it('makes no metal or diamond claim for unverified pieces', () => {
    expect(productFallbackDescription({ ...base, specificationVerified: false, priceOnRequest: true })).toBe(
      'Piece by Mangal Royal Studio.'
    );
  });
  it('follows the verified rules', () => {
    expect(
      productFallbackDescription({ ...base, specificationVerified: true, priceOnRequest: false, priceBreakup: plainBreakup })
    ).toBe('Piece — BIS-hallmarked 18K gold jewellery by Mangal Royal Studio.');
    expect(
      productFallbackDescription({ ...base, specificationVerified: true, priceOnRequest: false, priceBreakup: diamondBreakup })
    ).toContain('Lab-grown diamond jewellery');
  });
});

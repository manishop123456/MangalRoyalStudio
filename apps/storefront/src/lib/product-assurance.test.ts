import { describe, expect, it } from 'vitest';
import { metalLabel, pieceHasDiamonds, productEyebrow, productFallbackDescription } from './product-assurance';

const comp = (ct: string) => ({ totalCaratWeight: ct }) as never;

describe('pieceHasDiamonds', () => {
  it('is false for plain gold (no components, 0 diamond value)', () => {
    expect(
      pieceHasDiamonds({
        diamondComponents: [],
        priceBreakup: { totalDiamondCarats: '0.000', totalDiamondValueInr: '0.00' } as never,
      })
    ).toBe(false);
  });
  it('is true when a component has carats', () => {
    expect(pieceHasDiamonds({ diamondComponents: [comp('0.200')] })).toBe(true);
  });
  it('ignores 0 ct components', () => {
    expect(pieceHasDiamonds({ diamondComponents: [comp('0')] })).toBe(false);
  });
  it('uses the breakup diamond value when components are missing', () => {
    expect(pieceHasDiamonds({ diamondComponents: [], priceBreakup: { totalDiamondValueInr: '5600.00' } as never })).toBe(true);
  });
  it('treats a linked workbook spec as authoritative', () => {
    expect(pieceHasDiamonds({ diamondComponents: [comp('0.2')], pricingSpec: { diamondTotalCarat: '0' } as never })).toBe(false);
    expect(pieceHasDiamonds({ diamondComponents: [], pricingSpec: { diamondTotalCarat: '0.35' } as never })).toBe(true);
  });
});

describe('eyebrow and description', () => {
  it('labels metal by karat', () => {
    expect(metalLabel('18K')).toBe('18K gold');
    expect(metalLabel('14K')).toBe('14K gold');
    expect(metalLabel('950_PLATINUM')).toBe('950 platinum');
    expect(metalLabel('925_SILVER')).toBe('925 silver');
  });
  it('shows IGI only with diamonds', () => {
    expect(productEyebrow(true, '18K')).toBe('IGI-certified lab-grown diamond');
    expect(productEyebrow(false, '18K')).toBe('BIS-hallmarked 18K gold');
    expect(productFallbackDescription('Italian Band', false, '22K')).toBe(
      'Italian Band — BIS-hallmarked 22K gold jewellery by Mangal Royal Studio.'
    );
    expect(productFallbackDescription('Halo Ring', true, '18K')).toContain('IGI-certified');
  });
});

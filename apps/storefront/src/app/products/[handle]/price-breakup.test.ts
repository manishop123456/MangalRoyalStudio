import { describe, expect, it } from 'vitest';
import { inrExact, stoneGroups, wholeRupeeRows } from './PriceBreakupSection';

describe('price breakup helpers', () => {
  it('groups the stone list by shape and keeps carats when they add up to the priced total', () => {
    const groups = stoneGroups(
      [
        { shape: 'ROUND', pieces: 8, carat: '0.280' },
        { shape: 'MARQUISE', pieces: 16, carat: '1.030' },
        { shape: 'ROUND', pieces: 4, carat: '0.120' },
      ],
      1.43
    );
    expect(groups).toEqual([
      { shape: 'Round', pieces: 12, carat: 0.4 },
      { shape: 'Marquise', pieces: 16, carat: 1.03 },
    ]);
  });

  it('drops carats when the list disagrees with the total, skips placeholder notes, fixes the two misspellings', () => {
    const groups = stoneGroups(
      [
        { shape: 'MARUISE', pieces: 68, carat: '5.470' },
        { shape: 'ASCHER', pieces: 1, carat: '0.500' },
        { shape: 'PENDING' },
        { shape: 'WILL UPDATE AGAIN' },
        { shape: 'DGDM', pieces: 24, carat: '0.490' },
      ],
      7.27
    );
    expect(groups).toEqual([
      { shape: 'Marquise', pieces: 68, carat: null },
      { shape: 'Asscher', pieces: 1, carat: null },
      { shape: 'DGDM', pieces: 24, carat: null },
    ]);
  });

  it('labels a stone group with no shape in the workbook as Other stones', () => {
    // SKUDTG00144: "STONE (8)"
    expect(stoneGroups([{ shape: 'ROUND', pieces: 411, carat: '3.06' }, { shape: 'STONE', pieces: 8, carat: '0.099' }], 4.34)).toEqual([
      { shape: 'Round', pieces: 411, carat: null },
      { shape: 'Other stones', pieces: 8, carat: null },
    ]);
  });

  it('shows paise only when present', () => {
    expect(inrExact('19839.00')).toBe('₹19,839');
    expect(inrExact('1509.48')).toBe('₹1,509.48');
  });

  it.each([
    // sku, gold, making, diamonds, GST (exact), Price incl. GST - rows from the owner price list
    ['SKUDTG00149', 31824, 20592, 58240, 3319.68, 113976],
    ['SKUDTG00144', 67974.5, 43983.5, 121520, 7004.34, 240482],
    ['SKUDTG00213', 33957.5, 21972.5, 0, 1677.9, 57608],
    ['SKUDRG00088', 47679.2, 24508, 102760, 5248.416, 180196],
    ['SKUDRG00226', 17269.8, 8877, 10640, 1103.604, 37890],
    ['SKUDRG00250', 125682.2, 64603, 6160, 5893.356, 202339],
  ])('%s: whole-rupee rows, GST rounded, rows add up to the unchanged total', (_sku, gold, making, diamond, gst, total) => {
    const r = wholeRupeeRows({ gold, making, diamond }, gst, total);
    expect(r.gst).toBe(Math.round(gst));
    expect(r.gold + r.making + r.diamond + r.gst).toBe(total);
    for (const [shown, exact] of [[r.gold, gold], [r.making, making], [r.diamond, diamond]]) {
      expect(Number.isInteger(shown)).toBe(true);
      expect(Math.abs(shown - Math.round(exact))).toBeLessThanOrEqual(1);
    }
    if (diamond === 0) expect(r.diamond).toBe(0);
  });
});

import { breakupRows, breakupSummary, stoneSummary } from './PriceBreakupSection';
import { ringSizeLabel, stockState } from '../../../lib/stock';
import type { PriceCalculationBreakdown, ProductPricingSpecFacts } from '@mrs/shared';

describe('breakup redesign helpers', () => {
  // SKUDRG00146 as served live on 2026-12-11.
  const b = {
    payableMetalValueInr: '24378.00',
    makingChargeValueInr: '15774.00',
    totalDiamondValueInr: '71680.00',
    gstAmountInr: '3354.96',
  } as unknown as PriceCalculationBreakdown;

  it('summary line for the collapsed accordion', () => {
    expect(breakupSummary(breakupRows(b, 115187))).toBe('Gold ₹24,378 · Diamonds ₹71,680 · Making ₹15,774');
  });

  it('rows still add up to the unchanged total', () => {
    const r = breakupRows(b, 115187);
    expect(r.gold + r.making + r.diamond + r.gst).toBe(115187);
  });

  const spec = { skuTag: 'X', diamonds: [{ shape: 'ROUND', pieces: 1, carat: '2.560' }] } as ProductPricingSpecFacts;
  it('stone summary "1 Round", hidden for the shape-mismatch SKUs', () => {
    expect(stoneSummary('SKUDRG00146', spec, 2.56)).toBe('1 Round');
    expect(stoneSummary('SKUDRG00094', spec, 2.56)).toBe('');
    const other = { ...spec, diamonds: [{ shape: 'STONE', pieces: 8 }, { shape: 'PEAR', pieces: 2 }] } as ProductPricingSpecFacts;
    expect(stoneSummary('SKUDRG00146', other, 1)).toBe('8 other stones, 2 Pear');
  });

  it('stock state: priced pieces are in stock at 1, sold at 0; Price on request has none', () => {
    expect(stockState({ priceOnRequest: false, inventoryQuantity: 1 } as never)).toBe('in_stock');
    expect(stockState({ priceOnRequest: false, inventoryQuantity: 0 } as never)).toBe('sold');
    expect(stockState({ priceOnRequest: false, inventoryQuantity: 0, stockReserved: true } as never)).toBe('reserved');
    expect(stockState({ priceOnRequest: false, inventoryQuantity: 1, stockReserved: true } as never)).toBe('in_stock');
    expect(stockState({ priceOnRequest: true, inventoryQuantity: 1 } as never)).toBeNull();
  });

  it('ring size label only for plain numbers', () => {
    expect(ringSizeLabel('14')).toBe('Size 14');
    expect(ringSizeLabel('FREE')).toBeNull();
    expect(ringSizeLabel('')).toBeNull();
  });
});

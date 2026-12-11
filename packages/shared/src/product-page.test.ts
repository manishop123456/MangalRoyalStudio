import { describe, expect, it } from 'vitest';
import type { PriceCalculationBreakdown } from './types.js';
import {
  DEFAULT_PRODUCT_PAGE_SETTINGS,
  exchangeBuybackValues,
  METAL_COLOUR_HIDDEN_SKUS,
  metalColourLabel,
  ProductPageSettingsSchema,
  readProductPageSettings,
  standardRateComparison,
  STONE_SHAPE_HIDDEN_SKUS,
} from './product-page.js';

/** SKUDRG00146 as served by the live API on 2026-12-11 (14K, 2.868 g gold, 2.56 ct, ₹1,15,187). */
const b = {
  computedNetMetalWeightGrams: '2.868',
  metalRatePerGramInr: '8500.00',
  baseMetalValueInr: '24378.00',
  payableMetalValueInr: '24378.00',
  makingChargeMode: 'PER_GRAM_NET',
  makingChargeRateInput: '5500.00',
  makingChargeValueInr: '15774.00',
  totalDiamondCarats: '2.560',
  totalDiamondValueInr: '71680.00',
  diamondComponents: [{ appliedRatePerCaratInr: '28000.00' }],
  gstRatePercent: '3.00',
  gstAmountInr: '3354.96',
  finalProposedPriceInr: '115187.00',
} as unknown as PriceCalculationBreakdown;

describe('exchange / buyback value', () => {
  it('is gold at today\'s rate + diamonds, without making or GST', () => {
    expect(exchangeBuybackValues(b, DEFAULT_PRODUCT_PAGE_SETTINGS)).toEqual({ exchangeInr: 96058, buybackInr: 76846 });
  });
  it('follows the admin percentages', () => {
    expect(exchangeBuybackValues(b, { exchangePercent: 90, buybackPercent: 70 })).toEqual({ exchangeInr: 86452, buybackInr: 67241 });
  });
});

describe('standard-rate comparison', () => {
  it('compares making per gram and the diamond rate, savings incl. GST', () => {
    const c = standardRateComparison(b, DEFAULT_PRODUCT_PAGE_SETTINGS);
    expect(c.making).toMatchObject({ standardRateInr: 8500, actualRateInr: 5500, quantity: 2.868 });
    expect(c.diamond).toMatchObject({ standardRateInr: 35000, actualRateInr: 28000, quantity: 2.56 });
    // (3000 × 2.868 + 7000 × 2.56) × 1.03 = (8604 + 17920) × 1.03 = 27319.72
    expect(c.youSaveInr).toBe(27320);
  });
  it('never shows a saving where the standard rate is not higher', () => {
    const c = standardRateComparison(b, { standardMakingChargePerGramInr: 5500, standardDiamondRatePerCaratInr: 20000 });
    expect(c).toEqual({ making: null, diamond: null, youSaveInr: 0 });
  });
  it('plain gold pieces compare making only', () => {
    const plain = { ...b, totalDiamondCarats: '0', totalDiamondValueInr: '0', diamondComponents: [] } as unknown as PriceCalculationBreakdown;
    const c = standardRateComparison(plain, DEFAULT_PRODUCT_PAGE_SETTINGS);
    expect(c.diamond).toBeNull();
    expect(c.youSaveInr).toBe(Math.round(3000 * 2.868 * 1.03));
  });
});

describe('settings', () => {
  it('defaults: exchange line off, comparison on, no dispatch line', () => {
    expect(DEFAULT_PRODUCT_PAGE_SETTINGS).toMatchObject({
      dispatchTimeText: '',
      exchangePercent: 100,
      buybackPercent: 80,
      showExchangeValue: false,
      standardMakingChargePerGramInr: 8500,
      standardDiamondRatePerCaratInr: 35000,
      showStandardRateComparison: true,
    });
  });
  it('reads stored JSON key by key and ignores bad values', () => {
    expect(readProductPageSettings({ buybackPercent: 75, exchangePercent: 'x', extra: 1 })).toEqual({
      ...DEFAULT_PRODUCT_PAGE_SETTINGS,
      buybackPercent: 75,
    });
  });
  it('rejects out-of-range input', () => {
    expect(ProductPageSettingsSchema.safeParse({ ...DEFAULT_PRODUCT_PAGE_SETTINGS, buybackPercent: 120 }).success).toBe(false);
    expect(ProductPageSettingsSchema.safeParse({ ...DEFAULT_PRODUCT_PAGE_SETTINGS, other: true }).success).toBe(false);
  });
});

describe('spec display', () => {
  it('maps workbook colours', () => {
    expect(metalColourLabel('PINK')).toBe('Rose gold');
    expect(metalColourLabel('YELLOW (REFLECTING)')).toBe('Yellow gold');
    expect(metalColourLabel('WHITE')).toBe('White gold');
    expect(metalColourLabel('DUAL TONE (WHITE / PINK')).toBe('Two-tone');
    expect(metalColourLabel('GREEN')).toBeNull();
  });
  it('holds 21 colour and 27 shape mismatches', () => {
    expect(METAL_COLOUR_HIDDEN_SKUS.size).toBe(21);
    expect(STONE_SHAPE_HIDDEN_SKUS.size).toBe(27);
  });
});

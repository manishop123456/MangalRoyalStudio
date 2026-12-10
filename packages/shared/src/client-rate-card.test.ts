import { describe, expect, it } from 'vitest';
import { buildOwnerMarketRateCard, calculateJewelleryPrice } from './pricing-engine.js';
import type { DiamondRateMatrixEntry, JewelleryProductSpec, MetalRateRecord, PricingFormulaRule } from './types.js';

/**
 * Client rate card, 10 Dec 2026: 14K ₹8,500/g, 18K ₹10,700/g, making ₹5,500 per gram of gold weight,
 * diamond ₹28,000/ct at every size (incl. exactly 1.00 ct), GST 3%, rounded to the rupee.
 * Expected totals are the owner's "Price incl. GST" column in Mangal_Price_List_and_Breakup.xlsx.
 */
const at = '2026-12-10T00:00:00.000Z';
const metal = (purity: '14K' | '18K', rate: string): MetalRateRecord => ({
  id: `mr-${purity}`, metalType: 'GOLD', purity, ratePerGramInr: rate, currency: 'INR', source: 'Owner-updated market rates',
  isPlaceholder: false, effectiveAt: at, createdBy: 'ops', createdAt: at,
});
const slab = (id: string, min: string, max: string, minInclusive: boolean, maxInclusive: boolean): DiamondRateMatrixEntry => ({
  id, shape: 'ANY', sizeMinCarat: min, sizeMaxCarat: max, minInclusive, maxInclusive, colorGrade: 'ANY', clarityGrade: 'ANY',
  cutGrade: 'EXCELLENT', pricingType: 'PER_CARAT', rateInr: '28000.00', currency: 'INR', version: 1, isPlaceholder: false,
  isActive: true, effectiveAt: at, createdBy: 'ops', createdAt: at,
});
const METAL_RATES = [metal('14K', '8500.00'), metal('18K', '10700.00')];
const DIAMOND_RATES = [
  slab('under', '0.0001', '0.9999', true, true),
  slab('exact', '0.9999', '1.0000', false, true),
  slab('over', '1.0001', '99.0000', true, true),
];
const RULE: PricingFormulaRule = {
  id: 'rule-client', version: 3, name: 'Owner-updated market rates', description: '[MAKING_CHARGE_PER_GRAM_INR:5500.00]',
  status: 'APPROVED', isPlaceholderFormula: false, stoneWeightToGramsFactor: '0.2000', gstRatePercent: '3.00',
  gstMode: 'INCLUSIVE', roundingMode: 'NEAREST_1', maxPriceDeltaPercentThreshold: '15.00', defaultCertificationFeeInr: '0.00',
  defaultHallmarkFeeInr: '0.00', makingChargePerGramInr: '5500.00', useRateCardMakingCharge: true,
  confirmedGstPurities: ['14K', '18K'], diamondTierBasis: 'TOTAL_PRODUCT_CARAT', applyProductLevelFees: false,
  approvedBy: 'ops', approvedAt: at, createdAt: at,
};

function piece(sku: string, purity: '14K' | '18K', goldG: string, ct: string, extra: Partial<JewelleryProductSpec> = {}) {
  const product: JewelleryProductSpec = {
    id: sku, sku, handle: sku.toLowerCase(), title: sku, category: 'Rings', shopifyProductGid: '', shopifyVariantGid: '',
    currentShopifyPriceInr: '0.00', metalType: 'GOLD', metalPurity: purity, metalColor: 'YELLOW_GOLD',
    specificationVerified: true, grossWeightGrams: goldG, netMetalWeightGrams: goldG, netWeightMode: 'EXPLICIT_NET_WEIGHT',
    diamondComponents:
      Number(ct) > 0
        ? [{ componentName: 'Diamonds (total weight)', shape: 'OTHER', stoneCount: 1, totalCaratWeight: ct, colorGrade: 'NOT_STATED', clarityGrade: 'NOT_STATED' }]
        : [],
    makingChargeMode: 'PER_GRAM_NET', makingChargeValue: '0', wastageMode: 'NONE', wastageValue: '0', certificationFeeInr: '0',
    hallmarkFeeInr: '0', fixedAdjustmentInr: '0', manualPriceOverrideInr: null, pricingEnabled: true, inventoryQuantity: 0,
    updatedAt: at, ...extra,
  };
  return calculateJewelleryPrice({ product, metalRates: METAL_RATES, diamondRates: DIAMOND_RATES, rule: RULE });
}

describe('client rate card (10 Dec 2026) reproduces the owner price list', () => {
  it.each([
    // sku, karat, gold weight used (g), diamond ct, Price incl. GST
    ['SKUDRG00207', '14K', '2.334', '0.63', '51825.00'], // gold = gross 2.46 - 0.63 ct x 0.2
    ['SKUBGG00003', '18K', '18.034', '16.63', '780525.00'],
    ['SKUDNG00002', '14K', '36.044', '0', '519754.00'], // plain gold
    ['SKUDRG00012', '14K', '4.93', '1', '99931.00'], // exactly 1.00 ct
    ['SKUDBG00001', '18K', '8.91', '1.03', '178377.00'],
  ] as const)('%s', (sku, purity, gold, ct, expected) => {
    const b = piece(sku, purity, gold, ct);
    expect(b.priceOnRequest).toBe(false);
    expect(b.finalProposedPriceInr).toBe(expected);
    expect(b.makingChargeValueInr).toBe((Number(gold) * 5500).toFixed(2));
    expect(b.totalDiamondValueInr).toBe((Number(ct) * 28000).toFixed(2));
  });

  it('withholds the price when pricing is off or the specification is not verified', () => {
    const off = piece('X1', '14K', '3', '0.5', { pricingEnabled: false });
    expect(off.priceOnRequest).toBe(true);
    expect(off.priceOnRequestReason).toBe('PRICING_DISABLED');
    expect(off.finalProposedPriceInr).toBe('0.00');
    const unverified = piece('X2', '14K', '3', '0.5', { specificationVerified: false });
    expect(unverified.priceOnRequest).toBe(true);
    expect(unverified.priceOnRequestReason).toBe('SPECIFICATION_NOT_VERIFIED');
  });

  it('reports the exactly-1.00 ct rate as configured on the rate card', () => {
    const card = buildOwnerMarketRateCard({ metalRates: METAL_RATES, diamondRates: DIAMOND_RATES, rule: RULE });
    expect(card.rates.diamondExact1CaratStatus).toBe('CONFIGURED');
    expect(card.rates.diamondExact1CaratPerCaratInr).toBe('28000.00');
    const without = buildOwnerMarketRateCard({ metalRates: METAL_RATES, diamondRates: DIAMOND_RATES.filter((d) => d.id !== 'exact'), rule: RULE });
    expect(without.rates.diamondExact1CaratStatus).toBe('PENDING_OWNER_INPUT');
  });
});

import { describe, expect, it } from 'vitest';
import { checkSku } from './verify-prices-http.js';
import { toPublicProduct } from '../app.js';
import type { PriceListRow } from './apply-pricing-specs.js';

const priced: PriceListRow = { sku: 'A', status: 'PRICED', karat: 14, grossG: 1, netGivenG: 1, goldUsedG: 1, diamondCt: 0, priceInclGst: 51825 };
const blocked: PriceListRow = { ...priced, sku: 'B', status: 'BLOCKED', priceInclGst: null };

describe('verify-prices-http checkSku', () => {
  it('passes a priced SKU only when list and detail both serve the expected price with a matching breakup', () => {
    const p = { sku: 'A', effectivePriceInr: '51825.00', priceOnRequest: false };
    const detail = { product: { ...p, priceBreakup: { finalProposedPriceInr: '51825.00' } } };
    expect(checkSku(priced, p, detail).problems).toEqual([]);
    expect(checkSku(priced, { ...p, effectivePriceInr: '51827.00' }, detail).problems).toHaveLength(1);
    expect(checkSku(priced, p, { product: p }).problems).toEqual(['detail: no priceBreakup']);
    expect(checkSku(priced, undefined, detail).problems).toEqual(['missing from /api/v1/products']);
  });

  it('checks a held priced SKU (SKUPDG00085) like BLOCKED', () => {
    const por = { sku: 'A', effectivePriceInr: '0.00', priceOnRequest: true };
    expect(checkSku(priced, por, { product: por }, true).problems).toEqual([]);
    const live = { sku: 'A', effectivePriceInr: '51825.00', priceOnRequest: false };
    expect(checkSku(priced, live, { product: live }, true).problems.length).toBeGreaterThan(0);
  });

  it('passes a BLOCKED SKU only when it is Price on request with no breakup anywhere', () => {
    const p = { sku: 'B', effectivePriceInr: '0.00', priceOnRequest: true };
    expect(checkSku(blocked, p, { product: p }).problems).toEqual([]);
    const withBreakup = { ...p, priceBreakup: { finalProposedPriceInr: '0.00' } };
    expect(checkSku(blocked, withBreakup, { product: p, priceBreakup: {} }).problems).toEqual([
      'list: has priceBreakup',
      'detail: top-level priceBreakup present',
    ]);
  });
});

describe('toPublicProduct', () => {
  it('sends no breakup for a Price-on-request product', () => {
    const out = toPublicProduct({
      sku: 'B',
      currentShopifyPriceInr: '999.00',
      priceOnRequest: true,
      priceBreakup: { priceOnRequest: true, finalProposedPriceInr: '0.00', warnings: [] },
      purityBreakups: { '14K': { priceOnRequest: true, warnings: [] } },
    } as never);
    expect(out.priceOnRequest).toBe(true);
    expect(out.effectivePriceInr).toBe('0.00');
    expect(out.priceBreakup).toBeUndefined();
    expect(out.purityBreakups).toBeFalsy();
  });
});

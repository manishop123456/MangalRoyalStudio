import { describe, expect, it } from 'vitest';
import { Decimal } from 'decimal.js';
import {
  acceptance,
  checkRateCardSheet,
  componentShape,
  goldWeightGrams,
  mapMetalColor,
  selectSpecRow,
  skuKey,
  type PriceListRow,
  type SpecRowLike,
} from './apply-pricing-specs.js';

const row = (id: string, over: Partial<SpecRowLike>): SpecRowLike => ({
  id, skuTag: null, productTag: null, metalPurity: '14K', metalColor: null, ringSize: null,
  grossWeightG: '3.00', netWeightG: '3.00', diamondTotalCarat: '0.5', ...over,
});

describe('apply-pricing-specs', () => {
  it('normalises zero-padding in SKUs and Mangal tags', () => {
    expect(skuKey('SKUDRG0097')).toBe('DRG|97');
    expect(skuKey('SKUDRG00097')).toBe('DRG|97');
    expect(skuKey('DRG00097')).toBe('DRG|97');
    expect(skuKey('SKURIGO1656')).toBe('RIGO|1656');
  });

  it('selects the single workbook row: exact SKU, then padding / tag variants; never guesses', () => {
    const rows = [
      row('a', { skuTag: 'SKUDRG00146' }),
      row('b', { skuTag: 'SKUDRG0097', productTag: 'DRG00097' }),
      row('c', { skuTag: 'SKUDNG00002' }),
      // the same SKU typed again on an empty row: ignored
      row('d', { skuTag: 'SKUDNG00002', metalPurity: null, grossWeightG: null, netWeightG: null, diamondTotalCarat: null }),
      row('e', { skuTag: 'SKUX00001' }),
      row('f', { skuTag: 'SKUX00001', grossWeightG: '9.99' }),
      // identical rows typed twice (SKURIGO3115): one record, the first row
      row('g', { skuTag: 'SKURIGO3115', sourceRow: 24 }),
      row('h', { skuTag: 'SKURIGO3115', sourceRow: 25 }),
    ];
    expect(selectSpecRow('SKURIGO3115', rows)).toEqual({ row: rows[6] });
    expect(selectSpecRow('SKUDRG00146', rows)).toEqual({ row: rows[0] });
    expect(selectSpecRow('SKUDRG00097', rows)).toEqual({ row: rows[1] });
    expect(selectSpecRow('SKUDNG00002', rows)).toEqual({ row: rows[2] });
    expect(selectSpecRow('SKUX00001', rows)).toEqual({ error: '2 different workbook rows with data for this SKU' });
    expect(selectSpecRow('SKUNOPE001', rows)).toEqual({ error: 'not in workbook' });
  });

  it('applies the gold weight rule', () => {
    const d = (v: string) => new Decimal(v);
    // net < gross: net
    expect(goldWeightGrams(d('2.53'), d('2.42'), d('0.56')).toString()).toBe('2.42');
    // net == gross with diamonds: gross - ct x 0.2
    expect(goldWeightGrams(d('2.46'), d('2.46'), d('0.63')).toString()).toBe('2.334');
    // net == gross, no diamonds: plain gold
    expect(goldWeightGrams(d('5.62'), d('5.62'), d('0')).toString()).toBe('5.62');
    expect(() => goldWeightGrams(d('3.34'), d('3.384'), d('1'))).toThrow(/exceeds gross/);
  });

  it('maps only the colours the workbook uses and keeps an unstated colour null', () => {
    expect(mapMetalColor('PINK')).toBe('ROSE_GOLD');
    expect(mapMetalColor('WHITE')).toBe('WHITE_GOLD');
    expect(mapMetalColor('YELLOW')).toBe('YELLOW_GOLD');
    expect(mapMetalColor('DUAL TONE (WHITE / PINK')).toBe('TWO_TONE');
    expect(mapMetalColor(null)).toBeNull();
    expect(() => mapMetalColor('GREEN')).toThrow(/unrecognised/);
  });

  it('labels the priced diamond component by the one shape used, else OTHER', () => {
    expect(componentShape(row('x', { diamond1Shape: 'ROUND', diamond1Pieces: 11 }))).toEqual({ shape: 'ROUND', stoneCount: 11 });
    expect(
      componentShape(row('y', { diamond1Shape: 'ROUND', diamond1Pieces: 8, diamond2Shape: 'PEAR', diamond2Pieces: 4 }))
    ).toEqual({ shape: 'OTHER', stoneCount: 12 });
    expect(componentShape(row('z', { diamond1Shape: 'WILL UPDATE AGAIN', diamond1Pieces: null }))).toEqual({ shape: 'OTHER', stoneCount: 1 });
  });

  it('requires the price list rate card to equal the client rates in the script', () => {
    const ok = {
      '14K gold rate (₹ per gram)': 8500,
      '18K gold rate (₹ per gram)': 10700,
      'Making charge (₹ per gram of gold)': 5500,
      'Diamond rate (₹ per carat)': 28000,
      GST: 0.03,
    };
    expect(checkRateCardSheet(ok)).toEqual([]);
    expect(checkRateCardSheet({ ...ok, 'Diamond rate (₹ per carat)': 30000 })).toHaveLength(1);
  });

  it('passes the acceptance test only within ₹1, and only when BLOCKED rows stay Price on request', () => {
    const rows: PriceListRow[] = [
      { sku: 'A', status: 'PRICED', karat: 14, grossG: 1, netGivenG: 1, goldUsedG: 1, diamondCt: 0, priceInclGst: 14420 },
      { sku: 'B', status: 'PRICED - CHECK', karat: 14, grossG: 1, netGivenG: 1, goldUsedG: 1, diamondCt: 0, priceInclGst: 14420 },
      { sku: 'C', status: 'BLOCKED', karat: null, grossG: 1, netGivenG: 1, goldUsedG: null, diamondCt: 0, priceInclGst: null },
    ];
    const b = (price: string, por = false) =>
      ({ priceOnRequest: por, finalProposedPriceInr: price, priceOnRequestReason: por ? 'X' : null }) as never;
    const pass = acceptance(rows, new Map([['A', b('14421.00')], ['B', b('14419.00')], ['C', b('0.00', true)]]));
    expect(pass.failures).toEqual([]);
    const fail = acceptance(rows, new Map([['A', b('14422.00')], ['B', b('0.00', true)], ['C', b('5.00')]]));
    expect(fail.failures.map((f) => f.sku)).toEqual(['A', 'B', 'C']);
  });
});

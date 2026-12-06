import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as XLSX from 'xlsx';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { parseShape, parseWorkbook } from './import-pricing-spec.js';
import { mapPricingSpecFacts } from '../db/repositories/catalog-repository.js';

function workbook(sheets: Record<string, unknown[][]>): string {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mrs-spec-')), 'MANGAL JEWELLERY.xlsx');
  fs.writeFileSync(file, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  return file;
}

describe('pricing spec workbook import', () => {
  it('parses "SHAPE (count)" and never guesses a malformed count', () => {
    expect(parseShape('ROUND (1)')).toEqual({ shape: 'ROUND', pieces: 1, ok: true });
    expect(parseShape('MARQUISE (02)')).toEqual({ shape: 'MARQUISE', pieces: 2, ok: true });
    expect(parseShape('ROUND(4)')).toEqual({ shape: 'ROUND', pieces: 4, ok: true });
    expect(parseShape('ROUND (104')).toEqual({ shape: 'ROUND', pieces: null, ok: false });
    expect(parseShape('N.A')).toEqual({ shape: null, pieces: null, ok: false });
    expect(parseShape(null)).toEqual({ shape: null, pieces: null, ok: true });
  });

  it('maps columns by header name across differing sheet layouts and copies values without inventing any', () => {
    const file = workbook({
      'WOMEN RING ': [
        ['1)Serial number', '2)Mangal tag number', '3)SKU ID', '4)Gross weight', '5)Net weight', '6)Diamond weight.', 'GOLD', 'SIZE', 'METAL COLOR', 'SHAPE', 'CARAT', 'SHAPE', 'CARAT'],
        [1, 'DRG00146', 'SKUDRG00146', 3.38, 3.38, 2.56, 14, 14, 'PINK', 'ROUND (1)', 2.56, null, null],
        [2, null, null, null, null, null, null, null, null, null, null, null, null],
      ],
      'ITALIAN RING': [
        ['1)Serial number', '2)Mangal tag number', '3)SKU ID', '4)Gross weight', '5)Net weight', 'GOLD'],
        [1, 'RIGO0909', 'SKURIGO0909', "1.34'", 1.2, 18],
      ],
      DIAMNOND: [
        ['SR NO', 'TAG', 'DIAMOND WIEGHT'],
        [1, 'D-01', 0.5],
      ],
    });
    const { rows, issues, skipped } = parseWorkbook(file);
    expect(rows).toHaveLength(3);
    const ring = rows.find((r) => r.skuTag === 'SKUDRG00146')!;
    expect(ring).toMatchObject({
      sourceSheet: 'WOMEN RING',
      productTag: 'DRG00146',
      metalType: 'GOLD',
      metalPurity: '14K',
      metalColor: 'PINK',
      ringSize: '14',
      grossWeightG: '3.38',
      netWeightG: '3.38',
      diamondTotalCarat: '2.56',
      diamonds: [{ shape: 'ROUND', pieces: 1, carat: '2.56' }],
    });
    const italian = rows.find((r) => r.skuTag === 'SKURIGO0909')!;
    expect(italian.grossWeightG).toBeNull(); // "1.34'" is not a clean number: null, and reported
    expect(italian.ringSize).toBeNull();
    expect(italian.diamonds).toEqual([]);
    expect(issues.some((i) => i.value === "1.34'")).toBe(true);
    const loose = rows.find((r) => r.sourceSheet === 'DIAMNOND')!;
    expect(loose).toMatchObject({ skuTag: null, productTag: 'D-01', diamondTotalCarat: '0.5', metalType: null });
    expect(skipped).toHaveLength(1);
  });

  it('exposes only stated facts on the PDP payload (absent columns stay absent)', () => {
    const facts = mapPricingSpecFacts({
      skuTag: 'SKUDRG00146',
      metalType: 'GOLD',
      metalPurity: '14K',
      metalColor: 'PINK',
      ringSize: '14',
      grossWeightG: new Prisma.Decimal('3.38'),
      netWeightG: new Prisma.Decimal('3.38'),
      diamondTotalCarat: null,
      makingChargeMode: null,
      makingChargeValue: null,
      wastageMode: null,
      wastagePercent: null,
      certificationFeeInr: null,
      diamond1Shape: 'ROUND',
      diamond1Quality: null,
      diamond1Sieve: null,
      diamond1Pieces: 1,
      diamond1Carat: new Prisma.Decimal('2.56'),
      diamond2Shape: null,
      diamond2Quality: null,
      diamond2Sieve: null,
      diamond2Pieces: null,
      diamond2Carat: null,
      diamond3Shape: null,
      diamond3Pieces: null,
      diamond3Carat: null,
      diamond4Shape: null,
      diamond4Pieces: null,
      diamond4Carat: null,
      diamond5Shape: null,
      diamond5Pieces: null,
      diamond5Carat: null,
      hallmarked: null,
    } as Parameters<typeof mapPricingSpecFacts>[0]);
    expect(facts.grossWeightG).toBe('3.380');
    expect(facts.makingChargeValue).toBeUndefined();
    expect(facts.hallmarked).toBeUndefined();
    expect(facts.diamonds).toEqual([{ shape: 'ROUND', quality: undefined, sieve: undefined, pieces: 1, carat: '2.560' }]);
  });
});

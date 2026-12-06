/**
 * One-time import of the owner's product workbook (MANGAL JEWELLERY.xlsx) into ProductPricingSpec.
 *
 *   node dist/scripts/import-pricing-spec.js --file <path.xlsx>            # dry run: parse + report, no writes
 *   node dist/scripts/import-pricing-spec.js --file <path.xlsx> --apply    # write (one transaction + AuditLog)
 *
 * Rules:
 * - Columns are read by HEADER NAME, not position: the sheets differ (rings carry SIZE, Italian sheets have no
 *   diamonds, MEN RING says "METAL TONE", DIAMNOND is a tag/weight list).
 * - Values are copied, never invented. A cell that is not a clean number is stored as null and listed in the
 *   report. Columns the workbook does not have stay null.
 * - Rows with neither a SKU nor a tag (blank serial-only rows) are skipped and listed.
 * - Re-running replaces this file's rows (keyed by file + sheet + row), so the import is idempotent.
 * - It never touches ProductMetadata: every product stays unlinked (pricingSpecSku null).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as XLSX from 'xlsx';
import { Prisma, PrismaClient } from '@prisma/client';

type Cell = string | number | boolean | null;

export interface ParsedSpecRow {
  sourceFile: string;
  sourceSheet: string;
  sourceRow: number;
  serialNumber: string | null;
  skuTag: string | null;
  productTag: string | null;
  category: string;
  metalType: string | null;
  metalPurity: string | null;
  metalColor: string | null;
  ringSize: string | null;
  grossWeightG: string | null;
  netWeightG: string | null;
  diamondTotalCarat: string | null;
  diamonds: { shape: string | null; pieces: number | null; carat: string | null }[];
}

export interface ParseIssue {
  sheet: string;
  row: number;
  column: string;
  value: string;
  problem: string;
}

const norm = (h: Cell): string => String(h ?? '').replace(/^\s*\d+\)\s*/, '').replace(/[.\s]+$/, '').trim().toUpperCase();

function text(v: Cell): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

/** "ROUND (1)" -> { shape: ROUND, pieces: 1 }; "MARQUISE (02)" -> 2; "OVAL" -> pieces null. */
export function parseShape(raw: string | null): { shape: string | null; pieces: number | null; ok: boolean } {
  if (!raw) return { shape: null, pieces: null, ok: true };
  if (/^\s*N\.?\s*A\.?\s*$/i.test(raw)) return { shape: null, pieces: null, ok: false }; // "N.A" = not applicable
  const m = /^\s*([A-Za-z][A-Za-z \-]*?)\s*(?:\(\s*(\d+)\s*\))?\s*$/.exec(raw);
  if (!m) {
    // Malformed count such as "ROUND (104" or "ROUND(": keep the unambiguous shape name, never guess the count.
    const name = /^\s*([A-Za-z][A-Za-z \-]*?)\s*\(/.exec(raw);
    return { shape: name ? name[1]!.trim().toUpperCase() : null, pieces: null, ok: false };
  }
  return { shape: m[1]!.trim().toUpperCase(), pieces: m[2] ? Number(m[2]) : null, ok: true };
}

export function parseWorkbook(filePath: string): { rows: ParsedSpecRow[]; issues: ParseIssue[]; skipped: ParseIssue[] } {
  const wb = XLSX.read(fs.readFileSync(filePath), { type: 'buffer' });
  const sourceFile = path.basename(filePath);
  const rows: ParsedSpecRow[] = [];
  const issues: ParseIssue[] = [];
  const skipped: ParseIssue[] = [];

  for (const sheetName of wb.SheetNames) {
    const sheet = sheetName.trim();
    const grid = XLSX.utils.sheet_to_json<Cell[]>(wb.Sheets[sheetName]!, { header: 1, defval: null, raw: true });
    const header = (grid[0] || []).map(norm);
    const col = (name: string) => header.indexOf(name);
    const iSerial = Math.max(col('SERIAL NUMBER'), col('SR NO'));
    const iTag = Math.max(col('MANGAL TAG NUMBER'), col('TAG'));
    const iSku = col('SKU ID');
    const iGross = col('GROSS WEIGHT');
    const iNet = col('NET WEIGHT');
    const iDia = Math.max(col('DIAMOND WEIGHT'), col('DIAMOND WIEGHT'));
    const iGold = col('GOLD');
    const iSize = col('SIZE');
    const iColor = Math.max(col('METAL COLOR'), col('METAL TONE'));
    // Diamond groups: every SHAPE header followed by CARAT, plus any unlabelled pair right after the last one.
    const pairs: [number, number][] = [];
    header.forEach((h, i) => {
      if (h === 'SHAPE') pairs.push([i, i + 1]);
    });
    if (pairs.length) {
      const last = pairs[pairs.length - 1]![1];
      if (header[last + 1] === '' && header[last + 2] === '') pairs.push([last + 1, last + 2]);
    }

    const num = (r: Cell[], i: number, column: string, rowNo: number): string | null => {
      if (i < 0) return null;
      const v = r[i];
      if (v == null || String(v).trim() === '') return null;
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
      const s = String(v).trim();
      if (/^\d+(\.\d+)?$/.test(s)) return s;
      issues.push({ sheet, row: rowNo, column, value: s, problem: 'not a number: stored as null' });
      return null;
    };

    for (let ri = 1; ri < grid.length; ri++) {
      const r = grid[ri] || [];
      const rowNo = ri + 1; // spreadsheet row number
      if (!r.some((v) => v != null && String(v).trim() !== '')) continue;
      const sku = iSku >= 0 ? text(r[iSku] ?? null) : null;
      const tag = iTag >= 0 ? text(r[iTag] ?? null) : null;
      if (!sku && !tag) {
        skipped.push({ sheet, row: rowNo, column: '-', value: JSON.stringify(r.filter((v) => v != null)), problem: 'no SKU and no tag' });
        continue;
      }
      const pairCols = new Set(pairs.flat());
      r.forEach((v, ci) => {
        if (v != null && String(v).trim() !== '' && !header[ci] && !pairCols.has(ci)) {
          issues.push({ sheet, row: rowNo, column: `unlabelled col ${ci + 1}`, value: String(v), problem: 'value under an empty header: not stored' });
        }
      });
      const gold = num(r, iGold, 'GOLD', rowNo);
      const diamonds = pairs
        .map(([s, c], k) => {
          const parsed = parseShape(text(r[s] ?? null));
          if (!parsed.ok) issues.push({ sheet, row: rowNo, column: `SHAPE #${k + 1}`, value: String(r[s]), problem: 'not in "NAME (count)" form: shape name kept if unambiguous, pieces null' });
          return { shape: parsed.shape, pieces: parsed.pieces, carat: num(r, c, `CARAT #${k + 1}`, rowNo) };
        })
        .filter((d) => d.shape || d.carat);
      if (diamonds.length > 5) {
        issues.push({ sheet, row: rowNo, column: 'SHAPE', value: String(diamonds.length), problem: 'more than 5 diamond groups: extra groups not stored' });
      }
      rows.push({
        sourceFile,
        sourceSheet: sheet,
        sourceRow: rowNo,
        serialNumber: iSerial >= 0 ? text(r[iSerial] ?? null) : null,
        skuTag: sku,
        productTag: tag,
        category: sheet,
        // The column is headed GOLD and holds the karat; nothing else is assumed.
        metalType: gold ? 'GOLD' : null,
        metalPurity: gold ? `${gold}K` : null,
        metalColor: iColor >= 0 ? text(r[iColor] ?? null) : null,
        ringSize: iSize >= 0 ? text(r[iSize] ?? null) : null,
        grossWeightG: num(r, iGross, 'GROSS WEIGHT', rowNo),
        netWeightG: num(r, iNet, 'NET WEIGHT', rowNo),
        diamondTotalCarat: num(r, iDia, 'DIAMOND WEIGHT', rowNo),
        diamonds: diamonds.slice(0, 5),
      });
    }
  }
  return { rows, issues, skipped };
}

function toCreateInput(r: ParsedSpecRow): Prisma.ProductPricingSpecCreateManyInput {
  const d = (i: number) => r.diamonds[i];
  const dec = (s: string | null | undefined) => (s == null ? null : new Prisma.Decimal(s));
  return {
    sourceFile: r.sourceFile,
    sourceSheet: r.sourceSheet,
    sourceRow: r.sourceRow,
    serialNumber: r.serialNumber,
    skuTag: r.skuTag,
    productTag: r.productTag,
    category: r.category,
    metalType: r.metalType,
    metalPurity: r.metalPurity,
    metalColor: r.metalColor,
    ringSize: r.ringSize,
    grossWeightG: dec(r.grossWeightG),
    netWeightG: dec(r.netWeightG),
    diamondTotalCarat: dec(r.diamondTotalCarat),
    diamond1Shape: d(0)?.shape ?? null,
    diamond1Pieces: d(0)?.pieces ?? null,
    diamond1Carat: dec(d(0)?.carat),
    diamond2Shape: d(1)?.shape ?? null,
    diamond2Pieces: d(1)?.pieces ?? null,
    diamond2Carat: dec(d(1)?.carat),
    diamond3Shape: d(2)?.shape ?? null,
    diamond3Pieces: d(2)?.pieces ?? null,
    diamond3Carat: dec(d(2)?.carat),
    diamond4Shape: d(3)?.shape ?? null,
    diamond4Pieces: d(3)?.pieces ?? null,
    diamond4Carat: dec(d(3)?.carat),
    diamond5Shape: d(4)?.shape ?? null,
    diamond5Pieces: d(4)?.pieces ?? null,
    diamond5Carat: dec(d(4)?.carat),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const fileArg = args[args.indexOf('--file') + 1];
  const file = args.includes('--file') && fileArg ? fileArg : 'data/pricing/MANGAL_JEWELLERY.xlsx';
  const apply = args.includes('--apply');
  if (!fs.existsSync(file)) throw new Error(`Workbook not found: ${file}`);

  const { rows, issues, skipped } = parseWorkbook(file);
  const bySheet = new Map<string, number>();
  for (const r of rows) bySheet.set(r.sourceSheet, (bySheet.get(r.sourceSheet) || 0) + 1);
  const skuCounts = new Map<string, number>();
  for (const r of rows) if (r.skuTag) skuCounts.set(r.skuTag, (skuCounts.get(r.skuTag) || 0) + 1);
  const dupes = [...skuCounts].filter(([, n]) => n > 1);

  console.log(`Workbook: ${file}`);
  console.log(`Rows to import: ${rows.length} (with SKU: ${rows.filter((r) => r.skuTag).length}, tag only: ${rows.filter((r) => !r.skuTag).length})`);
  for (const [s, n] of bySheet) console.log(`  ${s}: ${n}`);
  console.log(`Skipped rows (no SKU and no tag): ${skipped.length}`);
  for (const s of skipped) console.log(`  ${s.sheet} row ${s.row}: ${s.value}`);
  console.log(`Value issues: ${issues.length}`);
  for (const i of issues) console.log(`  ${i.sheet} row ${i.row} ${i.column}: "${i.value}" (${i.problem})`);
  console.log(`SKUs that appear more than once (these never auto-resolve on a PDP): ${dupes.length}`);
  for (const [s, n] of dupes) console.log(`  ${s} x${n}`);

  if (!apply) {
    console.log('\nDRY RUN: nothing written. Re-run with --apply to import.');
    return;
  }

  const prisma = new PrismaClient();
  try {
    const sourceFile = rows[0]?.sourceFile || path.basename(file);
    const result = await prisma.$transaction(async (tx) => {
      const removed = await tx.productPricingSpec.deleteMany({ where: { sourceFile } });
      const created = await tx.productPricingSpec.createMany({ data: rows.map(toCreateInput) });
      const linked = await tx.productMetadata.count({ where: { pricingSpecSku: { not: null } } });
      await tx.auditLog.create({
        data: {
          actorEmail: 'ops@mangalroyalstudio.com',
          actorRole: 'SYSTEM',
          action: 'PRICING_SPEC_IMPORTED',
          entityType: 'ProductPricingSpec',
          entityId: sourceFile,
          summary: `Imported ${created.count} workbook rows from ${sourceFile} (replaced ${removed.count}). No product linked.`,
          afterData: { rows: created.count, replaced: removed.count, skipped: skipped.length, issues: issues.length, duplicateSkus: dupes.length, linkedProducts: linked },
        },
      });
      return { removed: removed.count, created: created.count, linked };
    });
    console.log(`\nAPPLIED: created ${result.created}, replaced ${result.removed}. Products with pricingSpecSku set: ${result.linked}.`);
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly = process.argv[1] && /import-pricing-spec\.(ts|js)$/.test(process.argv[1]);
if (invokedDirectly) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

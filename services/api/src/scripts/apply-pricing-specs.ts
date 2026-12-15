/**
 * Turns on prices for the products the owner marked PRICED / PRICED - CHECK in the price list workbook
 * (Mangal_Price_List_and_Breakup.xlsx), using the workbook rows already imported into ProductPricingSpec.
 *
 *   node dist/scripts/apply-pricing-specs.js --price-list <xlsx> [--publish-rates] [--report <out.json>]          # dry run
 *   node dist/scripts/apply-pricing-specs.js --price-list <xlsx> [--publish-rates] [--report <out.json>] --apply  # commit
 *
 * Everything runs in ONE transaction:
 *   1. (--publish-rates) publish the client rate card (values below; must equal the price list's "Rate Card" sheet).
 *   2. For every PRICED / PRICED - CHECK SKU: find its single workbook row, derive the gold weight
 *      (net if net < gross; gross - ct x 0.2 if net == gross and the piece has diamonds), check it equals the price
 *      list, then write a verified JewellerySpecification and link the product to that exact row.
 *   3. For every BLOCKED SKU: pricing off, link removed. SKUs passed with --hold SKU1,SKU2 (owner holds) get their
 *      verified spec and link but pricing off, and must come out Price on request.
 *   4. Acceptance test: the engine's price for each priced SKU must equal the price list's "Price incl. GST"
 *      within ₹1, and every BLOCKED SKU must be Price on request.
 * Any failure, or a dry run, rolls the whole transaction back. Nothing is guessed: a missing karat, weight or
 * an ambiguous workbook row aborts the run.
 */
import * as fs from 'node:fs';
import * as XLSX from 'xlsx';
import { Prisma, PrismaClient } from '@prisma/client';
import { Decimal } from 'decimal.js';
import {
  buildOwnerMarketRateCard,
  calculateJewelleryPrice,
  type DiamondShape,
  type JewelleryProductSpec,
} from '@mrs/shared';
import { mapProductToSpec, productInclude } from '../db/repositories/catalog-repository.js';
import { PostgresPricingRepository } from '../db/repositories/pricing-repository.js';

/** Client rate card, updated 15 Dec 2026 (was 14K 8,500 / 18K 10,700 / making 5,500 / diamond 28,000 on 10 Dec). */
export const CLIENT_RATE_CARD = {
  gold14kPerGramInr: '9500.00',
  gold18kPerGramInr: '11700.00',
  makingChargePerGramInr: '2800.00',
  diamondPerCaratInr: '25000.00',
  gstPercent: '3.00',
} as const;

const ACTOR = 'ops@mangalroyalstudio.com';
const STONE_GRAMS_PER_CARAT = new Decimal('0.2');

export type PriceListStatus = 'PRICED' | 'PRICED - CHECK' | 'BLOCKED';

export interface PriceListRow {
  sku: string;
  status: PriceListStatus;
  karat: number | null;
  grossG: number | null;
  netGivenG: number | null;
  goldUsedG: number | null;
  diamondCt: number | null;
  priceInclGst: number | null;
}

export interface SpecRowLike {
  id: string;
  sourceSheet?: string;
  sourceRow?: number;
  skuTag: string | null;
  productTag: string | null;
  metalPurity: string | null;
  metalColor: string | null;
  ringSize: string | null;
  grossWeightG: Prisma.Decimal | Decimal | string | null;
  netWeightG: Prisma.Decimal | Decimal | string | null;
  diamondTotalCarat: Prisma.Decimal | Decimal | string | null;
  diamond1Shape?: string | null;
  diamond1Pieces?: number | null;
  diamond2Shape?: string | null;
  diamond2Pieces?: number | null;
  diamond3Shape?: string | null;
  diamond3Pieces?: number | null;
  diamond4Shape?: string | null;
  diamond4Pieces?: number | null;
  diamond5Shape?: string | null;
  diamond5Pieces?: number | null;
  diamond1Carat?: Prisma.Decimal | Decimal | string | null;
  diamond2Carat?: Prisma.Decimal | Decimal | string | null;
  diamond3Carat?: Prisma.Decimal | Decimal | string | null;
  diamond4Carat?: Prisma.Decimal | Decimal | string | null;
  diamond5Carat?: Prisma.Decimal | Decimal | string | null;
}

/** Every value of a row that is priced or displayed; identical fingerprints are the same record typed twice. */
function fingerprint(r: SpecRowLike): string {
  const v = (x: unknown) => (x == null ? null : String(x));
  const rec = r as unknown as Record<string, unknown>;
  return JSON.stringify([
    r.metalPurity, r.metalColor, r.ringSize, v(r.grossWeightG), v(r.netWeightG), v(r.diamondTotalCarat),
    ...[1, 2, 3, 4, 5].flatMap((i) => [rec[`diamond${i}Shape`] ?? null, rec[`diamond${i}Pieces`] ?? null, v(rec[`diamond${i}Carat`])]),
  ]);
}

/** "SKUDRG0097", "SKUDRG00097" and tag "DRG00097" all give "DRG|97". */
export function skuKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = /^(?:SKU)?([A-Z]+?)0*(\d+)$/i.exec(value.trim().replace(/\s+/g, ''));
  return m ? `${m[1]!.toUpperCase()}|${Number(m[2])}` : null;
}

const hasData = (r: SpecRowLike) =>
  r.grossWeightG != null || r.netWeightG != null || r.metalPurity != null || r.diamondTotalCarat != null;

/**
 * The single workbook row for a SKU: exact SKU first, then zero-padding variants of the SKU or the Mangal tag.
 * Rows with no data at all (a SKU typed twice with an empty second row) are ignored, and identical duplicates
 * count once. Rows with data that differ are ambiguous and return an error, never a guess.
 */
export function selectSpecRow<T extends SpecRowLike>(sku: string, rows: T[]): { row: T } | { error: string } {
  const exact = rows.filter((r) => r.skuTag === sku);
  const key = skuKey(sku);
  const candidates = exact.length
    ? exact
    : rows.filter((r) => key !== null && (skuKey(r.skuTag) === key || skuKey(r.productTag) === key));
  const withData = candidates
    .filter(hasData)
    .sort((a, b) => (a.sourceRow ?? 0) - (b.sourceRow ?? 0));
  if (withData.length === 0) return { error: candidates.length ? 'workbook row has no data' : 'not in workbook' };
  // The same row typed twice (identical in every priced or displayed value) is one record: use the first.
  if (new Set(withData.map(fingerprint)).size > 1) {
    return { error: `${withData.length} different workbook rows with data for this SKU` };
  }
  return { row: withData[0]! };
}

/**
 * Gold weight rule (owner, 10 Dec 2026): net weight when it is below gross; when net equals gross and the piece has
 * diamonds, the diamonds were not deducted, so gold = gross - carat x 0.2 g. Otherwise net (plain gold).
 */
export function goldWeightGrams(gross: Decimal, net: Decimal, diamondCt: Decimal): Decimal {
  if (net.greaterThan(gross)) throw new Error(`net ${net.toString()} g exceeds gross ${gross.toString()} g`);
  if (net.lessThan(gross)) return net;
  if (diamondCt.greaterThan(0)) return gross.minus(diamondCt.times(STONE_GRAMS_PER_CARAT));
  return net;
}

const COLOR_MAP: Record<string, string> = {
  PINK: 'ROSE_GOLD',
  WHITE: 'WHITE_GOLD',
  YELLOW: 'YELLOW_GOLD',
  'YELLOW (REFLECTING)': 'YELLOW_GOLD',
};

/** Workbook colour -> stored metal colour. Unstated stays null; an unrecognised value aborts the run. */
export function mapMetalColor(raw: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  const v = raw.trim().toUpperCase();
  if (COLOR_MAP[v]) return COLOR_MAP[v]!;
  if (/^DUAL TONE/.test(v)) return 'TWO_TONE';
  throw new Error(`unrecognised metal colour "${raw}"`);
}

const KNOWN_SHAPES = new Set<DiamondShape>([
  'ROUND', 'CUSHION', 'EMERALD', 'PEAR', 'OVAL', 'PRINCESS', 'HEART', 'MARQUISE', 'RADIANT', 'ASSCHER', 'BAGUETTE',
]);

/** The priced component's shape: the one shape the stone list uses, else OTHER. Display only, never priced by. */
export function componentShape(row: SpecRowLike): { shape: DiamondShape; stoneCount: number } {
  const groups = [1, 2, 3, 4, 5]
    .map((i) => ({
      shape: (row as unknown as Record<string, string | null>)[`diamond${i}Shape`],
      pieces: (row as unknown as Record<string, number | null>)[`diamond${i}Pieces`],
    }))
    .filter((g) => g.shape);
  const shapes = new Set(groups.map((g) => g.shape!.toUpperCase()));
  const only = shapes.size === 1 ? ([...shapes][0] as DiamondShape) : null;
  const allCounted = groups.length > 0 && groups.every((g) => typeof g.pieces === 'number' && g.pieces > 0);
  return {
    shape: only && KNOWN_SHAPES.has(only) ? only : 'OTHER',
    stoneCount: allCounted ? groups.reduce((t, g) => t + (g.pieces as number), 0) : 1,
  };
}

const dec = (v: Prisma.Decimal | Decimal | string | number | null | undefined) =>
  v === null || v === undefined || v === '' ? null : new Decimal(String(v));

export function readPriceList(file: string): { rows: PriceListRow[]; rateCard: Record<string, number> } {
  const wb = XLSX.read(fs.readFileSync(file), { type: 'buffer' });
  const sheet = wb.Sheets['Price List'];
  const rc = wb.Sheets['Rate Card'];
  if (!sheet || !rc) throw new Error('Price list workbook must have "Price List" and "Rate Card" sheets');
  const grid = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, { header: 1, defval: null, raw: true });
  const header = (grid[0] || []).map((h) => String(h ?? '').trim());
  const col = (name: string) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`Price List column "${name}" not found`);
    return i;
  };
  const c = {
    sku: col('SKU'),
    status: col('Status'),
    karat: col('Karat'),
    gross: col('Gross wt (g)'),
    net: col('Net wt given (g)'),
    gold: col('Gold wt used (g)'),
    dia: col('Diamond wt (ct)'),
    price: col('Price incl. GST (₹)'),
  };
  const n = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
  const rows: PriceListRow[] = [];
  for (const r of grid.slice(1)) {
    const sku = r[c.sku] == null ? '' : String(r[c.sku]).trim();
    if (!sku) continue;
    const status = String(r[c.status] ?? '').trim() as PriceListStatus;
    if (!['PRICED', 'PRICED - CHECK', 'BLOCKED'].includes(status)) throw new Error(`${sku}: unknown status "${status}"`);
    rows.push({
      sku,
      status,
      karat: n(r[c.karat]),
      grossG: n(r[c.gross]),
      netGivenG: n(r[c.net]),
      goldUsedG: n(r[c.gold]),
      diamondCt: n(r[c.dia]),
      priceInclGst: n(r[c.price]),
    });
  }
  const rateCard: Record<string, number> = {};
  for (const r of XLSX.utils.sheet_to_json<(string | number | null)[]>(rc, { header: 1, defval: null, raw: true })) {
    if (typeof r[0] === 'string' && typeof r[1] === 'number') rateCard[r[0]] = r[1];
  }
  return { rows, rateCard };
}

/** The client rates in this script must be the rates the price list was calculated with. */
export function checkRateCardSheet(rateCard: Record<string, number>): string[] {
  const expect: [string, number][] = [
    ['14K gold rate (₹ per gram)', Number(CLIENT_RATE_CARD.gold14kPerGramInr)],
    ['18K gold rate (₹ per gram)', Number(CLIENT_RATE_CARD.gold18kPerGramInr)],
    ['Making charge (₹ per gram of gold)', Number(CLIENT_RATE_CARD.makingChargePerGramInr)],
    ['Diamond rate (₹ per carat)', Number(CLIENT_RATE_CARD.diamondPerCaratInr)],
    ['GST', Number(CLIENT_RATE_CARD.gstPercent) / 100],
  ];
  return expect
    .filter(([label, value]) => rateCard[label] !== value)
    .map(([label, value]) => `Rate Card "${label}" is ${rateCard[label]} in the workbook, ${value} in this script`);
}

export interface AcceptanceResult {
  sku: string;
  status: PriceListStatus;
  expected: number | null;
  engine: number | null;
  priceOnRequest: boolean;
  reason: string | null;
  ok: boolean;
}

export function acceptance(rows: PriceListRow[], priced: Map<string, ReturnType<typeof calculateJewelleryPrice>>) {
  const results: AcceptanceResult[] = rows.map((r) => {
    const b = priced.get(r.sku);
    const engine = b && !b.priceOnRequest ? Number(b.finalProposedPriceInr) : null;
    const ok =
      r.status === 'BLOCKED'
        ? Boolean(b?.priceOnRequest)
        : engine !== null && r.priceInclGst !== null && Math.abs(engine - r.priceInclGst) <= 1;
    return {
      sku: r.sku,
      status: r.status,
      expected: r.priceInclGst,
      engine,
      priceOnRequest: b ? Boolean(b.priceOnRequest) : true,
      reason: b?.priceOnRequestReason ?? (b ? null : 'PRODUCT_NOT_FOUND'),
      ok,
    };
  });
  return { results, failures: results.filter((x) => !x.ok) };
}

class DryRunRollback extends Error {}

async function main() {
  const args = process.argv.slice(2);
  const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const file = arg('--price-list');
  const reportPath = arg('--report');
  const apply = args.includes('--apply');
  const publishRates = args.includes('--publish-rates');
  const held = new Set((arg('--hold') || '').split(',').map((s) => s.trim()).filter(Boolean));
  if (!file || !fs.existsSync(file)) throw new Error('--price-list <xlsx> is required');

  const { rows, rateCard } = readPriceList(file);
  for (const sku of held) {
    if (!rows.some((r) => r.sku === sku && r.status !== 'BLOCKED')) throw new Error(`--hold ${sku}: not a priced SKU in the price list`);
  }
  const rateErrors = checkRateCardSheet(rateCard);
  if (rateErrors.length) throw new Error(rateErrors.join('\n'));
  const pricedRows = rows.filter((r) => r.status !== 'BLOCKED');
  const blockedRows = rows.filter((r) => r.status === 'BLOCKED');
  console.log(`Price list: ${rows.length} rows, ${pricedRows.length} to price, ${blockedRows.length} blocked.`);

  const prisma = new PrismaClient();
  let report: unknown = null;
  try {
    await prisma.$transaction(
      async (tx) => {
        const pricing = new PostgresPricingRepository(tx as unknown as PrismaClient);
        if (publishRates) {
          const before = buildOwnerMarketRateCard({
            metalRates: await pricing.getActiveMetalRates(),
            diamondRates: await pricing.getActiveDiamondRates(),
            rule: await pricing.getActivePricingRule(),
          });
          await pricing.publishOwnerMarketRateCardInTx(tx, {
            gold14kPerGramInr: CLIENT_RATE_CARD.gold14kPerGramInr,
            gold18kPerGramInr: CLIENT_RATE_CARD.gold18kPerGramInr,
            makingChargePerGramInr: CLIENT_RATE_CARD.makingChargePerGramInr,
            diamondUnder1CaratPerCaratInr: CLIENT_RATE_CARD.diamondPerCaratInr,
            diamondExact1CaratPerCaratInr: CLIENT_RATE_CARD.diamondPerCaratInr,
            diamondOver1CaratPerCaratInr: CLIENT_RATE_CARD.diamondPerCaratInr,
            notes:
              'Client rate card 15 Dec 2026: 14K ₹9,500/g, 18K ₹11,700/g, making ₹2,800/g of gold weight, diamond ₹25,000/ct (all sizes), GST 3%',
            beforeRateCard: before,
            actorEmail: ACTOR,
            actorRole: 'SYSTEM',
          });
          console.log('Rate card published (inside the transaction).');
        }

        const specRows = await tx.productPricingSpec.findMany();
        const errors: string[] = [];
        let written = 0;
        for (const r of pricedRows) {
          const found = selectSpecRow(r.sku, specRows);
          if ('error' in found) {
            errors.push(`${r.sku}: ${found.error}`);
            continue;
          }
          const s = found.row;
          const gross = dec(s.grossWeightG);
          const net = dec(s.netWeightG);
          // A blank diamond cell is 0 only where the owner priced the row with 0 ct (plain-gold PRICED - CHECK rows).
          const ct = dec(s.diamondTotalCarat) ?? (r.diamondCt === 0 ? new Decimal(0) : null);
          const purity = s.metalPurity;
          if (!gross || !net || ct === null || !purity) {
            errors.push(`${r.sku}: workbook row is missing ${[!gross && 'gross', !net && 'net', ct === null && 'diamond ct', !purity && 'karat'].filter(Boolean).join(', ')}`);
            continue;
          }
          if (!['14K', '18K'].includes(purity) || purity !== `${r.karat}K`) {
            errors.push(`${r.sku}: karat ${purity} in the workbook vs ${r.karat}K in the price list`);
            continue;
          }
          let gold: Decimal;
          let color: string | null;
          try {
            gold = goldWeightGrams(gross, net, ct);
            color = mapMetalColor(s.metalColor);
          } catch (e) {
            errors.push(`${r.sku}: ${(e as Error).message}`);
            continue;
          }
          const mismatch = [
            ['gross', gross, r.grossG],
            ['net', net, r.netGivenG],
            ['gold weight', gold, r.goldUsedG],
            ['diamond ct', ct, r.diamondCt],
          ].filter(([, a, b]) => b === null || (a as Decimal).minus(b as number).abs().greaterThan('0.0005'));
          if (mismatch.length) {
            errors.push(`${r.sku}: ${mismatch.map(([n, a, b]) => `${n} ${(a as Decimal).toString()} vs price list ${b}`).join('; ')}`);
            continue;
          }
          const product = await tx.productMetadata.findUnique({
            where: { sku: r.sku },
            include: { jewellerySpecification: true },
          });
          if (!product || product.status !== 'ACTIVE') {
            errors.push(`${r.sku}: no ACTIVE product with this SKU`);
            continue;
          }

          const fields = {
            metalType: 'GOLD',
            metalPurity: purity,
            metalColor: color,
            ringSize: s.ringSize,
            grossWeightGrams: gross.toFixed(3),
            netMetalWeightGrams: gold.toFixed(3),
            netWeightMode: 'EXPLICIT_NET_WEIGHT',
            makingChargeMode: 'PER_GRAM_NET',
            makingChargeValue: '0',
            wastageMode: 'NONE',
            wastageValue: '0',
            certificationFeeInr: '0',
            hallmarkFeeInr: '0',
            fixedAdjustmentInr: '0',
            manualPriceOverrideInr: null,
            pricingEnabled: !held.has(r.sku),
            specificationVerified: true,
          };
          const spec = await tx.jewellerySpecification.upsert({
            where: { productMetadataId: product.id },
            update: fields,
            create: { ...fields, productMetadataId: product.id },
          });
          await tx.diamondComponent.deleteMany({ where: { jewellerySpecificationId: spec.id } });
          if (ct.greaterThan(0)) {
            const { shape, stoneCount } = componentShape(s);
            await tx.diamondComponent.create({
              data: {
                jewellerySpecificationId: spec.id,
                // Priced on the workbook's total diamond weight; the stone list stays on the linked workbook row.
                componentName: 'Diamonds (total weight)',
                shape,
                stoneCount,
                totalCaratWeight: ct.toFixed(3),
                colorGrade: 'NOT_STATED',
                clarityGrade: 'NOT_STATED',
                cutGrade: null,
                certification: null,
              },
            });
          }
          await tx.productMetadata.update({
            where: { id: product.id },
            data: { pricingSpecId: s.id, pricingSpecSku: s.skuTag },
          });
          written++;
        }

        let blockedOff = 0;
        for (const r of blockedRows) {
          const product = await tx.productMetadata.findUnique({ where: { sku: r.sku } });
          if (!product) continue;
          await tx.productMetadata.update({ where: { id: product.id }, data: { pricingSpecId: null, pricingSpecSku: null } });
          const off = await tx.jewellerySpecification.updateMany({
            where: { productMetadataId: product.id },
            data: { pricingEnabled: false, specificationVerified: false },
          });
          blockedOff += off.count;
        }

        if (errors.length) throw new Error(`Spec load failed for ${errors.length} SKU(s):\n  ${errors.join('\n  ')}`);

        // Acceptance test on the data as written, with the active rates, through the same mapping the API uses.
        const [metalRates, diamondRates, rule] = await Promise.all([
          pricing.getActiveMetalRates(),
          pricing.getActiveDiamondRates(),
          pricing.getActivePricingRule(),
        ]);
        if (!rule) throw new Error('No APPROVED pricing rule: run with --publish-rates');
        const products = await tx.productMetadata.findMany({
          where: { sku: { in: rows.map((r) => r.sku) } },
          include: productInclude,
        });
        const breakdowns = new Map(
          products.map((p) => {
            const spec: JewelleryProductSpec = mapProductToSpec(p);
            return [p.sku, calculateJewelleryPrice({ product: spec, metalRates, diamondRates, rule })] as const;
          })
        );
        // Held SKUs are expected to be Price on request, exactly like BLOCKED.
        const { results, failures } = acceptance(
          rows.map((r) => (held.has(r.sku) ? { ...r, status: 'BLOCKED' as const, priceInclGst: null } : r)),
          breakdowns
        );
        const activeNotInList = await tx.productMetadata.count({
          where: { status: 'ACTIVE', sku: { notIn: rows.map((r) => r.sku) } },
        });
        report = {
          mode: apply ? 'APPLY' : 'DRY_RUN',
          ratesPublished: publishRates,
          rule: { version: rule.version, making: rule.makingChargePerGramInr },
          priced: pricedRows.length - held.size,
          held: [...held],
          specsWritten: written,
          blocked: blockedRows.length,
          blockedSpecsSwitchedOff: blockedOff,
          activeProductsNotInPriceList: activeNotInList,
          acceptance: { checked: results.length, passed: results.length - failures.length, failed: failures.length },
          failures,
          results,
        };
        console.log(JSON.stringify({ ...(report as object), results: undefined }, null, 2));
        if (failures.length) throw new Error(`Acceptance test failed for ${failures.length} SKU(s); rolled back.`);

        await tx.auditLog.create({
          data: {
            actorEmail: ACTOR,
            actorRole: 'SYSTEM',
            action: 'PRODUCT_PRICING_SPECS_APPLIED',
            entityType: 'JewellerySpecification',
            entityId: 'Mangal_Price_List_and_Breakup.xlsx',
            summary: `Prices on for ${written} products (PRICED / PRICED - CHECK), ${blockedRows.length} BLOCKED kept as Price on request. Acceptance: ${results.length - failures.length}/${results.length} within ₹1.`,
            afterData: { priced: pricedRows.map((r) => r.sku), blocked: blockedRows.map((r) => r.sku) } as Prisma.InputJsonValue,
          },
        });
        if (!apply) throw new DryRunRollback('dry run');
      },
      { timeout: 180_000, maxWait: 20_000 }
    );
    console.log('\nAPPLIED and committed.');
  } catch (e) {
    if (e instanceof DryRunRollback) console.log('\nDRY RUN passed: everything rolled back. Re-run with --apply to commit.');
    else throw e;
  } finally {
    if (reportPath && report) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    await prisma.$disconnect();
  }
}

const invokedDirectly = process.argv[1] && /apply-pricing-specs\.(ts|js)$/.test(process.argv[1]);
if (invokedDirectly) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

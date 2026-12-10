/**
 * Release acceptance test against the RUNNING API, not a copy of the formula.
 *
 *   node dist/scripts/verify-prices-http.js --base https://mangalroyalstudio.com --price-list <xlsx> [--report out.json]
 *
 * For every SKU in the owner's price list it reads what the site serves:
 *   - GET {base}/api/v1/products            (catalogue: one entry per ACTIVE product)
 *   - GET {base}/api/v1/products/{sku}      (product detail)
 * PRICED / PRICED - CHECK: effectivePriceInr on BOTH must equal "Price incl. GST" within ₹1, priceOnRequest false,
 *   and the detail priceBreakup must be present with the same total.
 * BLOCKED: priceOnRequest true, effectivePriceInr 0, and no priceBreakup / purityBreakups on either response.
 * --hold SKU1,SKU2: priced in the price list but held at Price on request by the owner; checked like BLOCKED.
 * Exits 1 on any failure.
 */
import * as fs from 'node:fs';
import { readPriceList, type PriceListRow } from './apply-pricing-specs.js';

interface PublicProduct {
  sku: string;
  effectivePriceInr?: string;
  priceOnRequest?: boolean;
  priceBreakup?: { finalProposedPriceInr: string } | null;
  purityBreakups?: unknown;
}

export interface HttpCheck {
  sku: string;
  status: PriceListRow['status'];
  expected: number | null;
  listPrice: number | null;
  detailPrice: number | null;
  problems: string[];
}

export function checkSku(
  row: PriceListRow,
  list?: PublicProduct,
  detail?: { product?: PublicProduct; priceBreakup?: unknown },
  held = false
): HttpCheck {
  const problems: string[] = [];
  const d = detail?.product;
  const price = (p?: PublicProduct) => (p?.effectivePriceInr === undefined ? null : Number(p.effectivePriceInr));
  if (!list) problems.push('missing from /api/v1/products');
  if (!d) problems.push('detail not found');
  if (row.status === 'BLOCKED' || held) {
    for (const [name, p] of [['list', list], ['detail', d]] as const) {
      if (!p) continue;
      if (p.priceOnRequest !== true) problems.push(`${name}: priceOnRequest is ${p.priceOnRequest}`);
      if (Number(p.effectivePriceInr ?? 0) !== 0) problems.push(`${name}: effectivePriceInr ${p.effectivePriceInr}`);
      if (p.priceBreakup != null) problems.push(`${name}: has priceBreakup`);
      if (p.purityBreakups != null) problems.push(`${name}: has purityBreakups`);
    }
    if (detail && detail.priceBreakup != null) problems.push('detail: top-level priceBreakup present');
  } else {
    const expected = row.priceInclGst;
    for (const [name, p] of [['list', list], ['detail', d]] as const) {
      if (!p) continue;
      if (p.priceOnRequest !== false) problems.push(`${name}: priceOnRequest is ${p.priceOnRequest}`);
      const got = price(p);
      if (got === null || expected === null || Math.abs(got - expected) > 1) {
        problems.push(`${name}: effectivePriceInr ${p.effectivePriceInr} vs expected ${expected}`);
      }
    }
    const b = d?.priceBreakup;
    if (!b) problems.push('detail: no priceBreakup');
    else if (Number(b.finalProposedPriceInr) !== price(d)) problems.push(`detail: breakup total ${b.finalProposedPriceInr} != ${d?.effectivePriceInr}`);
  }
  return { sku: row.sku, status: row.status, expected: row.priceInclGst, listPrice: price(list), detailPrice: price(d), problems };
}

async function getJson(url: string): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' } });
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt >= 3) throw new Error(`${url}: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const base = (arg('--base') || '').replace(/\/+$/, '');
  const file = arg('--price-list');
  if (!base || !file) throw new Error('--base <url> and --price-list <xlsx> are required');
  const { rows } = readPriceList(file);
  const held = new Set((arg('--hold') || '').split(',').map((s) => s.trim()).filter(Boolean));
  for (const sku of held) if (!rows.some((r) => r.sku === sku)) throw new Error(`--hold ${sku}: not in the price list`);

  const catalogue = (await getJson(`${base}/api/v1/products`)) as { products: PublicProduct[]; total: number };
  const bySku = new Map(catalogue.products.map((p) => [p.sku, p]));
  const checks: HttpCheck[] = [];
  for (const r of rows) {
    const detail = (await getJson(`${base}/api/v1/products/${encodeURIComponent(r.sku)}`)) as
      | { product?: PublicProduct; priceBreakup?: unknown }
      | undefined;
    checks.push(checkSku(r, bySku.get(r.sku), detail, held.has(r.sku)));
  }
  const listed = new Set(rows.map((r) => r.sku));
  const extra = catalogue.products.filter((p) => !listed.has(p.sku));
  const failures = checks.filter((c) => c.problems.length);
  const summary = {
    base,
    catalogueTotal: catalogue.total,
    priceListRows: rows.length,
    held: [...held],
    priced: {
      checked: checks.filter((c) => c.status !== 'BLOCKED' && !held.has(c.sku)).length,
      failed: failures.filter((c) => c.status !== 'BLOCKED' && !held.has(c.sku)).length,
    },
    heldPriceOnRequest: { checked: held.size, failed: failures.filter((c) => held.has(c.sku)).length },
    blocked: { checked: checks.filter((c) => c.status === 'BLOCKED').length, failed: failures.filter((c) => c.status === 'BLOCKED').length },
    activeProductsNotInPriceList: extra.map((p) => ({ sku: p.sku, priceOnRequest: p.priceOnRequest })),
    maxDifferenceInr: Math.max(0, ...checks.filter((c) => c.status !== 'BLOCKED' && !held.has(c.sku) && c.listPrice !== null && c.expected !== null).map((c) => Math.abs(c.listPrice! - c.expected!))),
    failures,
  };
  console.log(JSON.stringify(summary, null, 2));
  const report = arg('--report');
  if (report) fs.writeFileSync(report, JSON.stringify({ ...summary, checks }, null, 2));
  if (failures.length || extra.some((p) => !p.priceOnRequest)) process.exit(1);
}

const invokedDirectly = process.argv[1] && /verify-prices-http\.(ts|js)$/.test(process.argv[1]);
if (invokedDirectly) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

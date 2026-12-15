/**
 * Record the real certifying lab per piece (the catalogue holds none today: every product page used to claim IGI).
 *
 *   node dist/scripts/set-diamond-labs.js --file labs.tsv            (dry run)
 *   node dist/scripts/set-diamond-labs.js --file labs.tsv --apply    (one transaction)
 *
 * labs.tsv: one "SKU<TAB>LAB" per line, LAB = IGI | SGL | IDT. Every diamond component of the piece gets that lab.
 * A SKU with no diamond component, an unknown lab or a missing/inactive product aborts the whole run (nothing
 * written). Prices, stock and every other field are untouched.
 */
import * as fs from 'node:fs';
import { PrismaClient } from '@prisma/client';

const ACTOR = 'ops@mangalroyalstudio.com';
export const LABS = ['IGI', 'SGL', 'IDT'] as const;

export function parseLabFile(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || /^sku\b/i.test(line)) continue;
    const [sku, lab, ...rest] = line.split('\t').map((s) => s.trim());
    if (!sku || !lab || rest.length) throw new Error(`line ${i + 1}: expected "SKU<TAB>LAB"`);
    const L = lab.toUpperCase();
    if (!(LABS as readonly string[]).includes(L)) throw new Error(`line ${i + 1}: ${sku}: lab "${lab}" is not one of ${LABS.join(', ')}`);
    if (out.has(sku.toUpperCase())) throw new Error(`line ${i + 1}: ${sku} listed twice`);
    out.set(sku.toUpperCase(), L);
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const file = args.includes('--file') ? args[args.indexOf('--file') + 1] : undefined;
  const apply = args.includes('--apply');
  if (!file || !fs.existsSync(file)) throw new Error('--file <labs.tsv> is required');
  const labs = parseLabFile(fs.readFileSync(file, 'utf8'));
  const prisma = new PrismaClient();
  try {
    const result = await prisma.$transaction(async (tx) => {
      const changes: string[] = [];
      for (const [sku, lab] of labs) {
        const p = await tx.productMetadata.findUnique({ where: { sku }, include: { jewellerySpecification: { include: { diamondComponents: true } } } });
        if (!p || p.status !== 'ACTIVE') throw new Error(`${sku}: no ACTIVE product`);
        const comps = p.jewellerySpecification?.diamondComponents ?? [];
        if (comps.length === 0) throw new Error(`${sku}: no diamond component to certify`);
        for (const c of comps) {
          if (c.certification !== lab) {
            changes.push(`${sku}: ${c.certification ?? '(none)'} -> ${lab}`);
            await tx.diamondComponent.update({ where: { id: c.id }, data: { certification: lab } });
          }
        }
      }
      if (changes.length) {
        await tx.auditLog.create({
          data: { actorEmail: ACTOR, actorRole: 'SYSTEM', action: 'DIAMOND_LABS_SET', entityType: 'DiamondComponent', entityId: 'labs-file', summary: `Certifying lab recorded on ${changes.length} diamond components`, afterData: { changes } },
        });
      }
      if (!apply) throw Object.assign(new Error('DRY'), { changes });
      return changes;
    });
    console.log(JSON.stringify({ applied: result.length, changes: result }, null, 2));
  } catch (e) {
    if ((e as Error).message === 'DRY') {
      console.log(JSON.stringify({ wouldChange: (e as { changes: string[] }).changes }, null, 2));
      console.log('DRY RUN: rolled back. Re-run with --apply to commit.');
    } else throw e;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && /set-diamond-labs\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

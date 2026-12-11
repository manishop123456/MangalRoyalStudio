/**
 * One-off: every priced, tagged piece is one physical piece in stock.
 *
 *   node dist/scripts/set-ready-stock.js --expect 221            (dry run: prints what would change)
 *   node dist/scripts/set-ready-stock.js --expect 221 --apply    (one transaction)
 *
 * Priced = ACTIVE product whose JewellerySpecification has pricingEnabled = true. For each one:
 *   - no stock record        -> record created with availableQuantity 1 + one InventoryMovement
 *   - record at 0            -> set to 1 + one InventoryMovement
 *   - record already >= 1    -> left alone (never overwrites a stock count someone entered)
 * Also, on the same products, the description sentence "...; see the price breakup below." loses "below": the
 * product page now shows the breakup above the description. Prices are not touched.
 * The run aborts (nothing written) unless exactly --expect products are priced.
 */
import { PrismaClient } from '@prisma/client';

const ACTOR = 'ops@mangalroyalstudio.com';
const REASON = 'Ready stock: one tagged physical piece (owner brief 2026-12-11)';
export const OLD_SENTENCE = 'Price shown is inclusive of 3% GST; see the price breakup below.';
export const NEW_SENTENCE = 'Price shown is inclusive of 3% GST; see the price breakup.';

export function rewriteSentence(text: string | null): string | null {
  return text && text.includes(OLD_SENTENCE) ? text.split(OLD_SENTENCE).join(NEW_SENTENCE) : text;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const expectIdx = args.indexOf('--expect');
  const expected = expectIdx >= 0 ? Number(args[expectIdx + 1]) : NaN;
  if (!Number.isInteger(expected)) throw new Error('--expect <count> is required');

  const prisma = new PrismaClient();
  try {
    const summary = await prisma.$transaction(
      async (tx) => {
        const products = await tx.productMetadata.findMany({
          where: { status: 'ACTIVE', jewellerySpecification: { pricingEnabled: true } },
          include: { inventoryRecord: true },
          orderBy: { sku: 'asc' },
        });
        if (products.length !== expected) {
          throw new Error(`ABORT: ${products.length} priced ACTIVE products, expected ${expected}. Nothing written.`);
        }
        const created: string[] = [];
        const raised: string[] = [];
        const untouched: string[] = [];
        let descriptions = 0;
        let seo = 0;
        for (const p of products) {
          const inv = p.inventoryRecord;
          if (inv && inv.availableQuantity >= 1) {
            untouched.push(`${p.sku}=${inv.availableQuantity}`);
          } else {
            const record =
              inv ??
              (await tx.inventoryRecord.create({
                data: { productMetadataId: p.id, availableQuantity: 0, reservedQuantity: 0 },
              }));
            (inv ? raised : created).push(p.sku);
            await tx.inventoryRecord.update({ where: { id: record.id }, data: { availableQuantity: 1, lastSyncedAt: new Date() } });
            await tx.inventoryMovement.create({
              data: {
                inventoryRecordId: record.id,
                sku: p.sku,
                movementType: 'MANUAL_ADJUSTMENT',
                quantityDelta: 1 - record.availableQuantity,
                previousQuantity: record.availableQuantity,
                newQuantity: 1,
                reason: REASON,
                actorEmail: ACTOR,
              },
            });
          }
          const description = rewriteSentence(p.description);
          const seoDescription = rewriteSentence(p.seoDescription);
          if (description !== p.description || seoDescription !== p.seoDescription) {
            if (description !== p.description) descriptions++;
            if (seoDescription !== p.seoDescription) seo++;
            await tx.productMetadata.update({ where: { id: p.id }, data: { description, seoDescription } });
          }
        }
        const result = { priced: products.length, created: created.length, raisedFromZero: raised.length, untouched, descriptions, seoDescriptions: seo };
        await tx.auditLog.create({
          data: {
            actorEmail: ACTOR,
            actorRole: 'SYSTEM',
            action: 'PRODUCTS_READY_STOCK_SET',
            entityType: 'InventoryRecord',
            entityId: 'priced-products',
            summary: `Ready stock: ${created.length + raised.length} priced products set to 1 in stock (${untouched.length} already in stock, left alone); ${descriptions} descriptions and ${seo} SEO descriptions now say "see the price breakup".`,
            afterData: { ...result, skus: [...created, ...raised] },
          },
        });
        if (!apply) throw Object.assign(new Error('DRY_RUN'), { result });
        return result;
      },
      { timeout: 120_000 }
    );
    console.log(JSON.stringify({ applied: true, ...summary }, null, 2));
  } catch (e) {
    const err = e as Error & { result?: unknown };
    if (err.message === 'DRY_RUN') {
      console.log(JSON.stringify({ applied: false, dryRun: true, ...(err.result as object) }, null, 2));
    } else {
      throw e;
    }
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly = process.argv[1] && /set-ready-stock\.(ts|js)$/.test(process.argv[1]);
if (invokedDirectly) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

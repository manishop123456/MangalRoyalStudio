import type { JewelleryProductSpec } from '@mrs/shared';

/**
 * Ready stock: each priced, tagged piece is one physical piece. 'in_stock' while its stock count is above 0;
 * at 0 it is 'reserved' while an unpaid checkout holds it (released after 30 minutes) and 'sold' once paid.
 * Price-on-request pieces have no stock state (null): they are quoted on enquiry.
 */
export type StockState = 'in_stock' | 'reserved' | 'sold' | null;

export function stockState(
  product: Pick<JewelleryProductSpec, 'priceOnRequest' | 'priceBreakup' | 'inventoryQuantity' | 'stockReserved'>
): StockState {
  const por = Boolean(product.priceOnRequest ?? product.priceBreakup?.priceOnRequest ?? !product.priceBreakup);
  if (por) return null;
  if (Number(product.inventoryQuantity) > 0) return 'in_stock';
  return product.stockReserved === true ? 'reserved' : 'sold';
}

/** Ring size as stated by the workbook, e.g. "14" -> "Size 14". Anything that is not a plain number is hidden. */
export function ringSizeLabel(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  return /^\d{1,2}(\.\d)?$/.test(v) ? `Size ${Number(v)}` : null;
}

/**
 * Ring sizes the studio keeps as standard. PENDING OWNER CONFIRMATION (owner is sending the exact range): until
 * then this is a configurable placeholder. Sizes inside the range are selectable as standard; every other size is
 * labelled "Made to order" and routed to an enquiry instead of online checkout.
 */
export const STANDARD_RING_SIZE_RANGE = { min: 12, max: 20 } as const;
export const RING_SIZE_PICKER_RANGE = { min: 8, max: 26 } as const;

export function isStandardRingSize(size: number): boolean {
  return size >= STANDARD_RING_SIZE_RANGE.min && size <= STANDARD_RING_SIZE_RANGE.max;
}

/** "14" -> 14; anything that is not a plain size number -> null. */
export function parseRingSize(raw: string | null | undefined): number | null {
  const v = (raw ?? '').trim();
  return /^\d{1,2}$/.test(v) ? Number(v) : null;
}

export function ringSizeOptions(): number[] {
  const out: number[] = [];
  for (let s = RING_SIZE_PICKER_RANGE.min; s <= RING_SIZE_PICKER_RANGE.max; s++) out.push(s);
  return out;
}

import type { JewelleryProductSpec } from '@mrs/shared';

/**
 * Ready stock: each priced, tagged piece is one physical piece. 'in_stock' while its stock count is above 0,
 * 'sold' at 0. Price-on-request pieces have no stock state (null): they are quoted on enquiry.
 */
export type StockState = 'in_stock' | 'sold' | null;

export function stockState(product: Pick<JewelleryProductSpec, 'priceOnRequest' | 'priceBreakup' | 'inventoryQuantity'>): StockState {
  const por = Boolean(product.priceOnRequest ?? product.priceBreakup?.priceOnRequest ?? !product.priceBreakup);
  if (por) return null;
  return Number(product.inventoryQuantity) > 0 ? 'in_stock' : 'sold';
}

/** Ring size as stated by the workbook, e.g. "14" -> "Size 14". Anything that is not a plain number is hidden. */
export function ringSizeLabel(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  return /^\d{1,2}(\.\d)?$/.test(v) ? `Size ${Number(v)}` : null;
}

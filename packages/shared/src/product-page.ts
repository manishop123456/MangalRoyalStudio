import { z } from 'zod';
import type { PriceCalculationBreakdown } from './types.js';

/**
 * Admin-managed product-page settings (StoreSetting key "product_page_settings"). None of these change a
 * price: they only control what the product page says about stock, exchange/buyback and the standard rates.
 */
export interface ProductPageSettings {
  /** e.g. "Ships in 2–4 business days". Blank = no dispatch line at all (no number is ever invented). */
  dispatchTimeText: string;
  /** Lifetime exchange, % of the piece's current gold + diamond value. */
  exchangePercent: number;
  /** Buyback, % of the piece's current gold + diamond value. */
  buybackPercent: number;
  /** Show "Today's value of this piece: Exchange ₹X · Buyback ₹Y" in the breakup. OFF until the client confirms. */
  showExchangeValue: boolean;
  /** "Our standard studio rate" for making, ₹ per gram of gold. */
  standardMakingChargePerGramInr: number;
  /** "Our standard studio rate" for diamonds, ₹ per carat. */
  standardDiamondRatePerCaratInr: number;
  /** Struck standard rates + "You save" line. OFF = "Special online making charge" badge instead. */
  showStandardRateComparison: boolean;
  /** "View in 3D" button on product pages. Needs NEXT_PUBLIC_ENABLE_3D=true on the storefront too. OFF by default. */
  show3dViewer: boolean;
}

export const PRODUCT_PAGE_SETTINGS_KEY = 'product_page_settings';

export const DEFAULT_PRODUCT_PAGE_SETTINGS: ProductPageSettings = {
  dispatchTimeText: '',
  exchangePercent: 100,
  buybackPercent: 80,
  showExchangeValue: false,
  standardMakingChargePerGramInr: 8500,
  standardDiamondRatePerCaratInr: 35000,
  showStandardRateComparison: true,
  show3dViewer: false,
};

export const ProductPageSettingsSchema = z
  .object({
    dispatchTimeText: z.string().trim().max(80),
    exchangePercent: z.number().min(0).max(100),
    buybackPercent: z.number().min(0).max(100),
    showExchangeValue: z.boolean(),
    standardMakingChargePerGramInr: z.number().int().min(0).max(1_000_000),
    standardDiamondRatePerCaratInr: z.number().int().min(0).max(10_000_000),
    showStandardRateComparison: z.boolean(),
    show3dViewer: z.boolean(),
  })
  .strict();

/** Stored JSON -> settings; unknown or invalid keys fall back to the defaults, key by key. */
export function readProductPageSettings(raw: unknown): ProductPageSettings {
  const out: ProductPageSettings = { ...DEFAULT_PRODUCT_PAGE_SETTINGS };
  if (!raw || typeof raw !== 'object') return out;
  const shape = ProductPageSettingsSchema.shape;
  for (const key of Object.keys(shape) as (keyof ProductPageSettings)[]) {
    const parsed = shape[key].safeParse((raw as Record<string, unknown>)[key]);
    if (parsed.success) (out as unknown as Record<string, unknown>)[key] = parsed.data;
  }
  return out;
}

const n = (v: string | number | undefined | null) => {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
};

/**
 * Today's value of the piece for exchange/buyback: gold at today's rate for its karat × its gold weight, plus
 * diamonds at today's diamond rate, both exactly as the pricing engine computed them for today's price. Making
 * charges, GST and any other charge are not included.
 */
export function pieceValueTodayInr(breakup: PriceCalculationBreakdown): number {
  return n(breakup.baseMetalValueInr) + n(breakup.totalDiamondValueInr);
}

/** Exchange and buyback amounts in whole rupees (rounded half up). */
export function exchangeBuybackValues(
  breakup: PriceCalculationBreakdown,
  settings: Pick<ProductPageSettings, 'exchangePercent' | 'buybackPercent'>
): { exchangeInr: number; buybackInr: number } {
  const value = pieceValueTodayInr(breakup);
  const pct = (p: number) => Math.floor((value * p) / 100 + 0.5 + 1e-9);
  return { exchangeInr: pct(settings.exchangePercent), buybackInr: pct(settings.buybackPercent) };
}

export interface StandardRateLine {
  standardRateInr: number;
  actualRateInr: number;
  /** grams (making) or carats (diamonds) */
  quantity: number;
  /** (standard − actual) × quantity, before GST, in rupees (not rounded). */
  differenceInr: number;
}

export interface StandardRateComparison {
  making: StandardRateLine | null;
  diamond: StandardRateLine | null;
  /** Both differences plus GST at the breakup's GST rate, whole rupees. 0 when there is nothing to compare. */
  youSaveInr: number;
}

/**
 * The standard studio rates against the rates this price actually uses. A line is compared only when it is a
 * per-gram making charge / a single per-carat diamond rate and the standard rate is higher than the actual
 * one, so the page never shows a "saving" that is not there.
 */
export function standardRateComparison(
  breakup: PriceCalculationBreakdown,
  settings: Pick<ProductPageSettings, 'standardMakingChargePerGramInr' | 'standardDiamondRatePerCaratInr'>
): StandardRateComparison {
  const grams = n(breakup.computedNetMetalWeightGrams);
  const ct = n(breakup.totalDiamondCarats);

  let making: StandardRateLine | null = null;
  const actualMaking = n(breakup.makingChargeRateInput);
  if (/^PER_GRAM/.test(String(breakup.makingChargeMode)) && grams > 0 && settings.standardMakingChargePerGramInr > actualMaking) {
    making = {
      standardRateInr: settings.standardMakingChargePerGramInr,
      actualRateInr: actualMaking,
      quantity: grams,
      differenceInr: (settings.standardMakingChargePerGramInr - actualMaking) * grams,
    };
  }

  let diamond: StandardRateLine | null = null;
  const rates = [...new Set((breakup.diamondComponents || []).map((d) => n(d.appliedRatePerCaratInr)))];
  if (ct > 0 && rates.length === 1 && settings.standardDiamondRatePerCaratInr > rates[0]!) {
    diamond = {
      standardRateInr: settings.standardDiamondRatePerCaratInr,
      actualRateInr: rates[0]!,
      quantity: ct,
      differenceInr: (settings.standardDiamondRatePerCaratInr - rates[0]!) * ct,
    };
  }

  const before = (making?.differenceInr ?? 0) + (diamond?.differenceInr ?? 0);
  const withGst = before * (1 + n(breakup.gstRatePercent) / 100);
  return { making, diamond, youSaveInr: before > 0 ? Math.floor(withGst + 0.5 + 1e-9) : 0 };
}

/**
 * Pieces whose photograph disagrees with the workbook ("Photo vs data checks" sheet of
 * Mangal_Product_Names_for_Approval.xlsx). Until the client confirms, the page hides the stated value rather
 * than show a colour / stone shape that may be wrong.
 */
export const METAL_COLOUR_HIDDEN_SKUS: ReadonlySet<string> = new Set([
  'SKUDRG00012', 'SKUDRG00028', 'SKUDRG00057', 'SKUDRG00088', 'SKUDRG00109', 'SKUDRG00110', 'SKUDRG00079',
  'SKUDRG00094', 'SKUDRG00137', 'SKUDRG00181', 'SKUDRG00188', 'SKUDRG00207', 'SKUDRG00247', 'SKUDRG00252',
  'SKUDRG00253', 'SKUDRG00260', 'SKUDRG00265', 'SKUDRG00267', 'SKUDRG00269', 'SKUDRG00276', 'SKUDRG0041',
]);

export const STONE_SHAPE_HIDDEN_SKUS: ReadonlySet<string> = new Set([
  'SKUDTG00001', 'SKUDTG00059', 'SKUDTG00063', 'SKUDTG00085', 'SKUDTG00115', 'SKUDTG00118', 'SKUDTG00167',
  'SKUDTG00182', 'SKUDTG00190', 'SKUDTG00210', 'SKUDTG00211', 'SKUDRG00094', 'SKUDRG00107', 'SKUDRG00120',
  'SKUDRG00122', 'SKUDRG00129', 'SKUDRG00132', 'SKUDRG00133', 'SKUDRG00180', 'SKUDRG00188', 'SKUDRG00226',
  'SKUDRG00240', 'SKUDRG00247', 'SKUDRG00265', 'SKUDRG00266', 'SKUDRG00267', 'SKUDRG00269',
]);

/** Workbook metal colour -> customer wording. Unknown values return null (hidden, never guessed). */
export function metalColourLabel(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const v = raw.trim().toUpperCase().replace(/_/g, ' ');
  if (/^(DUAL|TWO)[ -]?TONE/.test(v)) return 'Two-tone';
  if (/^(PINK|ROSE)( GOLD)?\b/.test(v)) return 'Rose gold';
  if (/^YELLOW( GOLD)?\b/.test(v)) return 'Yellow gold';
  if (/^WHITE( GOLD)?\b/.test(v)) return 'White gold';
  return null;
}

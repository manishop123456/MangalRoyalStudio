import React, { useEffect, useState } from 'react';
import {
  exchangeBuybackValues,
  standardRateComparison,
  STONE_SHAPE_HIDDEN_SKUS,
  type PriceCalculationBreakdown,
  type PricingSpecDiamond,
  type ProductPageSettings,
  type ProductPricingSpecFacts,
} from '@mrs/shared';
import { ChevronDownIcon } from '../../../components/chrome/icons';

/** ₹ with paise only when the amount has them, so the rows add up exactly to the total. */
export function inrExact(value: string | number): string {
  const n = Number(value || 0);
  const hasPaise = Math.abs(n - Math.round(n)) >= 0.005;
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: hasPaise ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** "2.3340" -> "2.334" */
const num = (s: string | number) => String(Number(s));

/** Workbook entries that are notes, not stones. */
const NOT_A_STONE = /^(PENDING|WILL UPDATE.*|N\.?A\.?)$/i;
/** Workbook entries that name no shape ("STONE (8)"): shown as "Other stones". */
const NO_SHAPE = /^STONES?$/i;
export const OTHER_STONES = 'Other stones';
/** Two shape names misspelt in the workbook. */
const SHAPE_SPELLING: Record<string, string> = { MARUISE: 'MARQUISE', ASCHER: 'ASSCHER' };

function shapeLabel(raw: string): string {
  if (NO_SHAPE.test(raw)) return OTHER_STONES;
  const s = SHAPE_SPELLING[raw.toUpperCase()] ?? raw.toUpperCase();
  if (!/\s/.test(s) && s.length <= 4 && !/^(OVAL|PEAR)$/.test(s)) return s; // abbreviations such as DGDM
  return s.charAt(0) + s.slice(1).toLowerCase();
}

/**
 * Whole-rupee amounts for the breakup rows. GST is the GST amount rounded to the rupee and the total is the
 * server total, unchanged. Gold, making and diamonds are rounded so that the four rows add up exactly to the
 * total: each is floored, and the remaining rupees go to the rows with the largest paise (or come off the rows
 * with the smallest). A row therefore differs from its own rounding by at most ₹1, and only when the paise
 * cannot all round the same way.
 */
export function wholeRupeeRows(
  parts: { gold: number; making: number; diamond: number },
  gstExact: number,
  total: number
): { gold: number; making: number; diamond: number; gst: number } {
  const gst = Math.floor(gstExact + 0.5);
  const keys = ['gold', 'making', 'diamond'] as const;
  const out = { gold: 0, making: 0, diamond: 0, gst };
  for (const k of keys) out[k] = Math.floor(parts[k] + 1e-9);
  let remainder = total - gst - keys.reduce((t, k) => t + out[k], 0);
  const frac = (k: (typeof keys)[number]) => parts[k] - Math.floor(parts[k] + 1e-9);
  const byFracDesc = [...keys].filter((k) => parts[k] > 0).sort((a, b) => frac(b) - frac(a));
  for (let i = 0; remainder > 0 && byFracDesc.length; i++, remainder--) out[byFracDesc[i % byFracDesc.length]!] += 1;
  for (let i = byFracDesc.length - 1; remainder < 0 && byFracDesc.length; i = (i - 1 + byFracDesc.length) % byFracDesc.length, remainder++) {
    out[byFracDesc[i]!] -= 1;
  }
  return out;
}

export interface StoneGroup {
  shape: string;
  pieces: number | null;
  carat: number | null;
}

/**
 * The workbook's stone list grouped by shape (counts and carats summed; a group with an unknown count or carat
 * makes that shape's total unknown). Placeholder notes such as "PENDING" are left out. Carats are dropped from
 * every group when the listed carats do not add up to the diamond total the price uses, so the page never shows
 * two different carat figures for the same piece.
 */
export function stoneGroups(diamonds: PricingSpecDiamond[], totalCt: number): StoneGroup[] {
  const byShape = new Map<string, StoneGroup>();
  for (const d of diamonds) {
    if (!d.shape || NOT_A_STONE.test(d.shape.trim())) continue;
    const label = shapeLabel(d.shape.trim());
    const g = byShape.get(label) ?? { shape: label, pieces: 0, carat: 0 };
    g.pieces = g.pieces === null || d.pieces == null ? null : g.pieces + d.pieces;
    g.carat = g.carat === null || !d.carat ? null : g.carat + Number(d.carat);
    byShape.set(label, g);
  }
  const groups = [...byShape.values()];
  const listed = groups.reduce((t, g) => t + (g.carat ?? NaN), 0);
  const consistent = Number.isFinite(listed) && Math.abs(listed - totalCt) < 0.005;
  return groups.map((g) => ({ ...g, carat: consistent && g.carat !== null ? Math.round(g.carat * 1000) / 1000 : null }));
}

/**
 * "1 Round", "74 Round, 6 Pear", "8 other stones": stone counts by shape for one line of text. Empty when the
 * piece's photograph disagrees with the workbook shape (STONE_SHAPE_HIDDEN_SKUS) or no shape is stated.
 */
export function stoneSummary(sku: string, spec: ProductPricingSpecFacts | null, totalCt: number): string {
  if (!spec || STONE_SHAPE_HIDDEN_SKUS.has(sku.toUpperCase())) return '';
  return stoneGroups(spec.diamonds, totalCt)
    .map((g) =>
      g.shape === OTHER_STONES
        ? g.pieces
          ? `${g.pieces} other ${g.pieces === 1 ? 'stone' : 'stones'}`
          : 'Other stones'
        : g.pieces
          ? `${g.pieces} ${g.shape}`
          : g.shape
    )
    .join(', ');
}

/** The rupee amounts shown in the breakup rows (sum = total). */
export function breakupRows(breakup: PriceCalculationBreakdown, total: number) {
  return wholeRupeeRows(
    {
      gold: Number(breakup.payableMetalValueInr),
      making: Number(breakup.makingChargeValueInr),
      diamond: Number(breakup.totalDiamondValueInr),
    },
    Number(breakup.gstAmountInr),
    total
  );
}

/** Collapsed-accordion summary on mobile: "Gold ₹24,378 · Diamonds ₹71,680 · Making ₹15,774". */
export function breakupSummary(rows: ReturnType<typeof wholeRupeeRows>): string {
  return [
    `Gold ${inrExact(rows.gold)}`,
    rows.diamond > 0 ? `Diamonds ${inrExact(rows.diamond)}` : null,
    `Making ${inrExact(rows.making)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface DiamondTableRow {
  shape: string;
  quality: string;
  pieces: number | null;
  carat: number | null;
}

/** Quality grades are shown only when a record states one; the catalogue's NOT_STATED / blank placeholders are not grades. */
function statedQuality(...parts: (string | null | undefined)[]): string {
  const real = parts.map((p) => String(p ?? '').trim()).filter((p) => p && !/^(NOT[_ ]STATED|ANY|PENDING|N\.?A\.?)$/i.test(p));
  return real.length ? real.join(' ') : 'Not stated';
}

/**
 * Rows of the Diamond Price Breakup table, every value from the product's own records: the workbook stone list
 * grouped by shape (count, weight, quality when the workbook gives one), or - when no stone list can be shown for
 * the piece (none linked, or its photo disagrees with the workbook shape) - one row from the priced diamond
 * component(s). Unknown quantities/weights are shown as an em dash, never estimated.
 */
export function diamondTableRows(
  sku: string,
  spec: ProductPricingSpecFacts | null,
  breakup: PriceCalculationBreakdown,
  totalCt: number
): DiamondTableRow[] {
  const groups = spec && !STONE_SHAPE_HIDDEN_SKUS.has(sku.toUpperCase()) ? stoneGroups(spec.diamonds, totalCt) : [];
  if (groups.length > 0 && spec) {
    return groups.map((g) => {
      const qualities = [...new Set(spec.diamonds.filter((d) => d.shape && shapeLabel(d.shape.trim()) === g.shape).map((d) => statedQuality(d.quality)))];
      return { shape: g.shape, quality: qualities.length === 1 ? qualities[0]! : 'Not stated', pieces: g.pieces, carat: g.carat };
    });
  }
  const comps = breakup.diamondComponents ?? [];
  const pieces = comps.reduce<number | null>((t, c) => (t === null || !c.stoneCount ? null : t + c.stoneCount), 0);
  return [{ shape: 'Diamonds', quality: statedQuality(), pieces, carat: totalCt }];
}

function StruckRate({ standard, unit }: { standard: number; unit: string }) {
  return (
    <span className="pdp-breakup__std" title="Our standard studio rate">
      <span className="pdp-breakup__std-label">Standard rate</span>{' '}
      <s>
        {inrExact(standard)}/{unit}
      </s>
    </span>
  );
}

/**
 * "Price breakup" for a piece with a live, server-computed price: a share bar, gold (karat, weight × rate),
 * making and diamonds (with the struck standard studio rate when that comparison is switched on), GST and the
 * total. Every amount comes from the server breakdown; the standard rates and the exchange values never change
 * the price. On phones the card is a collapsed accordion (summary line); on wider screens it is always open.
 */
export function PriceBreakupSection({
  breakup,
  spec,
  sku,
  total,
  settings,
  open,
  onToggle,
}: {
  breakup: PriceCalculationBreakdown;
  spec: ProductPricingSpecFacts | null;
  sku: string;
  total: number;
  settings: ProductPageSettings;
  open: boolean;
  onToggle: () => void;
}) {
  const goldG = Number(breakup.computedNetMetalWeightGrams);
  const ct = Number(breakup.totalDiamondCarats);
  const metalName = breakup.metalType === 'GOLD' ? 'Gold' : breakup.metalType;
  const rows = breakupRows(breakup, total);
  const comparison = settings.showStandardRateComparison ? standardRateComparison(breakup, settings) : null;
  const exchange = settings.showExchangeValue ? exchangeBuybackValues(breakup, settings) : null;
  const diamondRate = breakup.diamondComponents[0]?.appliedRatePerCaratInr ?? 0;
  const diamondRows = diamondTableRows(sku, spec, breakup, ct);
  const totalPieces = diamondRows.every((d) => d.pieces !== null) ? diamondRows.reduce((t, d) => t + (d.pieces ?? 0), 0) : null;

  // Wide screens show the card open regardless of the accordion state; keep aria-expanded truthful there.
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, []);
  const expanded = open || wide;

  const segments = [
    { key: 'gold', label: 'Gold', value: rows.gold },
    { key: 'making', label: 'Making', value: rows.making },
    { key: 'diamond', label: 'Diamonds', value: rows.diamond },
    { key: 'gst', label: 'GST', value: rows.gst },
  ].filter((s) => s.value > 0);
  const pct = (v: number) => (total > 0 ? (v / total) * 100 : 0);

  return (
    <section
      id="price-breakup"
      className={`pdp-specs pdp-breakup ${open ? 'is-open' : ''}`}
      aria-labelledby="pdp-breakup-title"
      data-testid="price-breakup"
    >
      <h2 id="pdp-breakup-title" className="pdp-specs__head pdp-breakup__head">
        <button
          type="button"
          className="pdp-breakup__toggle"
          aria-expanded={expanded}
          aria-controls="pdp-breakup-body"
          onClick={onToggle}
          tabIndex={wide ? -1 : 0}
        >
          <span className="pdp-breakup__title">Price breakup</span>
          <span className="pdp-breakup__summary" data-testid="breakup-summary">
            {breakupSummary(rows)}
          </span>
          <ChevronDownIcon size={16} className="pdp-breakup__chev" />
        </button>
      </h2>
      <div id="pdp-breakup-body" className="pdp-specs__body pdp-breakup__body">
        <div className="pdp-breakup__bar" role="img" aria-label={segments.map((s) => `${s.label} ${Math.round(pct(s.value))}%`).join(', ')}>
          {segments.map((s) => (
            <span key={s.key} className={`pdp-breakup__seg pdp-breakup__seg--${s.key}`} style={{ width: `${pct(s.value)}%` }} />
          ))}
        </div>
        <ul className="pdp-breakup__legend" aria-hidden="true">
          {segments.map((s) => (
            <li key={s.key}>
              <span className={`pdp-breakup__swatch pdp-breakup__seg--${s.key}`} />
              {s.label} {Math.round(pct(s.value))}%
            </li>
          ))}
        </ul>

        <h3 className="pdp-breakup__h3">Gold Price Breakup</h3>
        <table className="pdp-breakup__table" data-testid="gold-breakup-table">
          <thead>
            <tr>
              <th scope="col">Component</th>
              <th scope="col">Rate</th>
              <th scope="col">Weight</th>
              <th scope="col">Final value</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">
                {metalName} {breakup.metalPurity}
              </th>
              <td>{inrExact(breakup.metalRatePerGramInr)}/g</td>
              <td>{num(goldG)} g</td>
              <td>{inrExact(rows.gold)}</td>
            </tr>
            <tr data-testid="breakup-making">
              <th scope="row">
                Making charges
                {!settings.showStandardRateComparison && (
                  <span className="pdp-breakup__badge" data-testid="special-making-badge">
                    Special online making charge
                  </span>
                )}
              </th>
              <td>
                {comparison?.making && <StruckRate standard={comparison.making.standardRateInr} unit="g" />}
                <span className="pdp-breakup__actual">{inrExact(breakup.makingChargeRateInput)}/g</span>
              </td>
              <td>{num(goldG)} g</td>
              <td>{inrExact(rows.making)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={3}>
                Gold &amp; making
              </th>
              <td>{inrExact(rows.gold + rows.making)}</td>
            </tr>
          </tfoot>
        </table>

        {ct > 0 && (
          <div data-testid="breakup-diamonds">
            <h3 className="pdp-breakup__h3">Diamond Price Breakup</h3>
            <table className="pdp-breakup__table" data-testid="diamond-breakup-table">
              <thead>
                <tr>
                  <th scope="col">Shape</th>
                  <th scope="col">Quality</th>
                  <th scope="col">Quantity</th>
                  <th scope="col">Weight</th>
                </tr>
              </thead>
              <tbody>
                {diamondRows.map((d) => (
                  <tr key={d.shape}>
                    <th scope="row">{d.shape}</th>
                    <td>{d.quality}</td>
                    <td>{d.pieces ?? '—'}</td>
                    <td>{d.carat !== null ? `${num(d.carat)} ct` : '—'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={2}>
                    Total
                  </th>
                  <td>{totalPieces ?? '—'}</td>
                  <td>{num(ct)} ct</td>
                </tr>
                <tr className="pdp-breakup__tr-value">
                  <th scope="row" colSpan={3}>
                    Total Diamond Value
                    <span className="pdp-breakup__sub">
                      {comparison?.diamond && <StruckRate standard={comparison.diamond.standardRateInr} unit="ct" />}{' '}
                      <span className="pdp-breakup__actual">{inrExact(diamondRate)}/ct</span> × {num(ct)} ct
                    </span>
                  </th>
                  <td>{inrExact(rows.diamond)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        <dl className="pdp-specs__list">
          <div className="pdp-specs__row">
            <dt>GST {Number(breakup.gstRatePercent)}%</dt>
            <dd>{inrExact(rows.gst)}</dd>
          </div>
          <div className="pdp-specs__row pdp-specs__row--total">
            <dt>Total</dt>
            <dd>{inrExact(total)}</dd>
          </div>
        </dl>
        {comparison && comparison.youSaveInr > 0 && (
          <p className="pdp-breakup__save" data-testid="breakup-you-save">
            You save {inrExact(comparison.youSaveInr)} on {comparison.making && comparison.diamond ? 'making & diamonds' : comparison.making ? 'making' : 'diamonds'}
          </p>
        )}
        {exchange && (
          <p className="pdp-breakup__exchange" data-testid="breakup-exchange">
            Today&rsquo;s value of this piece: Exchange {inrExact(exchange.exchangeInr)} · Buyback {inrExact(exchange.buybackInr)}
            <span className="pdp-breakup__sub">Gold at today&rsquo;s rate and diamonds at today&rsquo;s rate; making charges, GST and coloured stones not included.</span>
          </p>
        )}
        <p className="pdp-breakup__foot">Prices follow today&rsquo;s gold and diamond rates.</p>
      </div>
    </section>
  );
}

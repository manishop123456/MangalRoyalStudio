import React from 'react';
import type { PriceCalculationBreakdown, PricingSpecDiamond, ProductPricingSpecFacts } from '@mrs/shared';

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
/** Two shape names misspelt in the workbook. */
const SHAPE_SPELLING: Record<string, string> = { MARUISE: 'MARQUISE', ASCHER: 'ASSCHER' };

function shapeLabel(raw: string): string {
  const s = SHAPE_SPELLING[raw.toUpperCase()] ?? raw.toUpperCase();
  if (!/\s/.test(s) && s.length <= 4 && !/^(OVAL|PEAR)$/.test(s)) return s; // abbreviations such as DGDM
  return s.charAt(0) + s.slice(1).toLowerCase();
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
 * "Price breakup" for a piece with a live, server-computed price: gold (karat, weight × rate), making, diamonds
 * (total carat × rate, stone list by shape), GST and total. Every amount comes from the server breakdown.
 */
export function PriceBreakupSection({
  breakup,
  spec,
  total,
}: {
  breakup: PriceCalculationBreakdown;
  spec: ProductPricingSpecFacts | null;
  total: number;
}) {
  const goldG = Number(breakup.computedNetMetalWeightGrams);
  const ct = Number(breakup.totalDiamondCarats);
  const metalName = breakup.metalType === 'GOLD' ? 'Gold' : breakup.metalType;
  const gross = spec?.grossWeightG ? Number(spec.grossWeightG) : null;
  const net = spec?.netWeightG ? Number(spec.netWeightG) : null;
  // Gold weight derived as gross − diamonds (net was recorded equal to gross): say so.
  const derivedFromGross = gross !== null && net !== null && net === gross && ct > 0 && Math.abs(goldG - gross) > 0.0005;
  const groups = spec ? stoneGroups(spec.diamonds, ct) : [];
  const rounding = Number(breakup.roundingAdjustmentInr);

  return (
    <section className="pdp-specs pdp-breakup" aria-labelledby="pdp-breakup-title" data-testid="price-breakup">
      <h2 id="pdp-breakup-title" className="pdp-specs__head">
        Price breakup
      </h2>
      <div className="pdp-specs__body">
        <dl className="pdp-specs__list">
          <div className="pdp-specs__row">
            <dt>
              {metalName} ({breakup.metalPurity})
              <span className="pdp-breakup__sub">
                {num(goldG)} g × {inrExact(breakup.metalRatePerGramInr)}/g
              </span>
              {derivedFromGross && (
                <span className="pdp-breakup__sub">
                  Gold weight = {num(gross!)} g gross − {num(Math.round(ct * 0.2 * 1000) / 1000)} g diamonds
                </span>
              )}
            </dt>
            <dd>{inrExact(breakup.payableMetalValueInr)}</dd>
          </div>
          <div className="pdp-specs__row">
            <dt>
              Making charges
              <span className="pdp-breakup__sub">
                {num(goldG)} g × {inrExact(breakup.makingChargeRateInput)}/g
              </span>
            </dt>
            <dd>{inrExact(breakup.makingChargeValueInr)}</dd>
          </div>
          {ct > 0 && (
            <div className="pdp-specs__row">
              <dt>
                Diamonds ({num(ct)} ct)
                <span className="pdp-breakup__sub">
                  {num(ct)} ct × {inrExact(breakup.diamondComponents[0]?.appliedRatePerCaratInr ?? 0)}/ct
                </span>
                {groups.length > 0 && (
                  <ul className="pdp-breakup__stones" aria-label="Stones by shape">
                    {groups.map((g) => (
                      <li key={g.shape}>
                        {[
                          g.shape,
                          g.pieces ? `${g.pieces} ${g.pieces === 1 ? 'stone' : 'stones'}` : null,
                          g.carat !== null ? `${num(g.carat)} ct` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </li>
                    ))}
                  </ul>
                )}
              </dt>
              <dd>{inrExact(breakup.totalDiamondValueInr)}</dd>
            </div>
          )}
          <div className="pdp-specs__row">
            <dt>GST ({Number(breakup.gstRatePercent)}%)</dt>
            <dd>{inrExact(breakup.gstAmountInr)}</dd>
          </div>
          {Math.abs(rounding) >= 0.005 && (
            <div className="pdp-specs__row pdp-breakup__minor">
              <dt>Rounded to the rupee</dt>
              <dd>
                {rounding < 0 ? '−' : '+'}
                {inrExact(Math.abs(rounding))}
              </dd>
            </div>
          )}
          <div className="pdp-specs__row pdp-specs__row--total">
            <dt>Total</dt>
            <dd>{inrExact(total)}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

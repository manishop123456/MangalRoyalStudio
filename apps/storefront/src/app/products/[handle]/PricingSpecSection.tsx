import React from 'react';
import type { ProductPricingSpecFacts } from '@mrs/shared';

/** "3.380" -> "3.38"; keeps the workbook's value, only drops trailing zeros. */
const trim = (s: string) => String(Number(s));
const title = (s: string) => {
  const t = s.toLowerCase().replace(/(^|[\s_(/-])\w/g, (c) => c.toUpperCase()).replace(/_/g, ' ');
  // The workbook has "DUAL TONE (WHITE / PINK" with no closing bracket.
  return (t.match(/\(/g) || []).length > (t.match(/\)/g) || []).length ? `${t})` : t;
};
const inr = (s: string) => `₹${Number(s).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * "Specifications" from the studio's product workbook (ProductPricingSpec). Rendered only when the server
 * attached a spec, i.e. the product is linked to exactly one workbook row. Facts only, row by row: there is no
 * gold or diamond rate, so nothing here is priced or totalled. Rows the workbook does not state are left out.
 */
export function PricingSpecSection({
  spec,
  stonesInBreakup = false,
}: {
  spec: ProductPricingSpecFacts;
  /** The price breakup lists the stones by shape, so they are not repeated here. */
  stonesInBreakup?: boolean;
}) {
  const rows: { label: string; value: string }[] = [];
  if (spec.metalType) rows.push({ label: 'Metal', value: title(spec.metalType) });
  if (spec.metalPurity) rows.push({ label: 'Purity', value: spec.metalPurity });
  if (spec.metalColor) rows.push({ label: 'Metal colour', value: title(spec.metalColor) });
  if (spec.ringSize) rows.push({ label: 'Ring size', value: spec.ringSize });
  if (spec.grossWeightG) rows.push({ label: 'Gross weight', value: `${trim(spec.grossWeightG)} g` });
  if (spec.netWeightG) rows.push({ label: 'Net weight (as recorded)', value: `${trim(spec.netWeightG)} g` });
  if (spec.diamondTotalCarat) rows.push({ label: 'Total diamond weight', value: `${trim(spec.diamondTotalCarat)} ct` });
  if (!stonesInBreakup) spec.diamonds.forEach((d, i) => {
    const parts = [
      d.shape ? title(d.shape) : null,
      d.pieces != null ? `${d.pieces} ${d.pieces === 1 ? 'stone' : 'stones'}` : null,
      d.carat ? `${trim(d.carat)} ct` : null,
      d.quality ? `Quality ${d.quality}` : null,
      d.sieve ? `Sieve ${d.sieve}` : null,
    ].filter(Boolean);
    if (parts.length) rows.push({ label: spec.diamonds.length > 1 ? `Diamonds ${i + 1}` : 'Diamonds', value: parts.join(' · ') });
  });
  if (spec.makingChargeMode || spec.makingChargeValue) {
    rows.push({
      label: 'Making charge',
      value: [spec.makingChargeMode ? title(spec.makingChargeMode) : null, spec.makingChargeValue ? inr(spec.makingChargeValue) : null]
        .filter(Boolean)
        .join(' · '),
    });
  }
  if (spec.wastageMode || spec.wastagePercent) {
    rows.push({
      label: 'Wastage',
      value: [spec.wastageMode ? title(spec.wastageMode) : null, spec.wastagePercent ? `${trim(spec.wastagePercent)}%` : null]
        .filter(Boolean)
        .join(' · '),
    });
  }
  if (spec.certificationFeeInr) rows.push({ label: 'Certification fee', value: inr(spec.certificationFeeInr) });
  if (spec.hallmarked != null) rows.push({ label: 'Hallmarked', value: spec.hallmarked ? 'Yes' : 'No' });

  if (rows.length === 0) return null;
  return (
    <section className="pdp-specs" aria-labelledby="pdp-workbook-specs-title" data-testid="pricing-spec-section">
      <h2 id="pdp-workbook-specs-title" className="pdp-specs__head">
        Specifications
      </h2>
      <div className="pdp-specs__body">
        <dl className="pdp-specs__list">
          {rows.map((row) => (
            <div key={row.label} className="pdp-specs__row">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

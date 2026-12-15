import React from 'react';
import { METAL_COLOUR_HIDDEN_SKUS, metalColourLabel, type ProductPricingSpecFacts } from '@mrs/shared';
import { DiamondLineIcon, HallmarkLineIcon } from '../../../components/chrome/icons';
import { stoneSummary } from './PriceBreakupSection';

/** "3.380" -> "3.38"; keeps the workbook's value, only drops trailing zeros. */
const trim = (s: string | number) => String(Number(s));
const title = (s: string) => s.toLowerCase().replace(/(^|[\s_(/-])\w/g, (c) => c.toUpperCase()).replace(/_/g, ' ');

type IconKind = 'metal' | 'purity' | 'colour' | 'size' | 'weight' | 'diamond';

function SpecIcon({ kind }: { kind: IconKind }) {
  const common = { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': true } as const;
  switch (kind) {
    case 'diamond':
      return <DiamondLineIcon size={20} />;
    case 'purity':
      return <HallmarkLineIcon size={20} />;
    case 'colour':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor" stroke="none" opacity="0.35" />
        </svg>
      );
    case 'size':
    case 'metal':
      return (
        <svg {...common}>
          <circle cx="12" cy="14" r="6.5" />
          <path d="M9.5 6.5 12 4l2.5 2.5" />
        </svg>
      );
    case 'weight':
      return (
        <svg {...common}>
          <path d="M6 9h12l2 11H4z" />
          <circle cx="12" cy="6" r="2" />
        </svg>
      );
  }
}

/**
 * "Specifications" from the studio's product workbook (ProductPricingSpec), for a product linked to exactly one
 * workbook row. Facts only; anything the workbook does not state, or that disagrees with the photograph
 * (METAL_COLOUR_HIDDEN_SKUS; stone shapes via stoneSummary), is left out rather than guessed.
 *
 * `goldWeightG` is the gold weight the live price uses (from the server breakup); without a live price it is
 * not shown, since the workbook's own net weight is not always the gold weight.
 */
export function PricingSpecSection({
  spec,
  sku,
  goldWeightG,
  labs = [],
}: {
  spec: ProductPricingSpecFacts;
  sku: string;
  goldWeightG?: string | null;
  /** Certifying lab(s) the product record states; empty = none claimed. */
  labs?: string[];
}) {
  const rows: { label: string; value: string; icon: IconKind }[] = [];
  if (spec.metalType) rows.push({ label: 'Metal', value: title(spec.metalType), icon: 'metal' });
  if (spec.metalPurity) rows.push({ label: 'Purity', value: spec.metalPurity, icon: 'purity' });
  const colour = METAL_COLOUR_HIDDEN_SKUS.has(sku.toUpperCase()) ? null : metalColourLabel(spec.metalColor);
  if (colour) rows.push({ label: 'Metal colour', value: colour, icon: 'colour' });
  if (spec.ringSize) rows.push({ label: 'Ring size', value: spec.ringSize, icon: 'size' });
  if (goldWeightG && Number(goldWeightG) > 0) rows.push({ label: 'Gold weight', value: `${trim(goldWeightG)} g`, icon: 'weight' });
  if (spec.grossWeightG) rows.push({ label: 'Gross weight', value: `${trim(spec.grossWeightG)} g`, icon: 'weight' });
  const ct = Number(spec.diamondTotalCarat || 0);
  if (ct > 0) {
    const stones = stoneSummary(sku, spec, ct);
    rows.push({
      label: 'Diamonds',
      value: [labs.length ? `${labs.join(' & ')}-certified lab-grown` : 'Lab-grown', `${trim(ct)} ct`, stones || null].filter(Boolean).join(' · '),
      icon: 'diamond',
    });
  }
  if (spec.hallmarked != null) rows.push({ label: 'Hallmarked', value: spec.hallmarked ? 'Yes' : 'No', icon: 'purity' });

  if (rows.length === 0) return null;
  return (
    <section className="pdp-specs" aria-labelledby="pdp-workbook-specs-title" data-testid="pricing-spec-section">
      <h2 id="pdp-workbook-specs-title" className="pdp-specs__head">
        Specifications
      </h2>
      <div className="pdp-specs__body">
        <dl className="pdp-specgrid">
          {rows.map((row) => (
            <div key={row.label} className={`pdp-specgrid__item${row.icon === 'diamond' ? ' pdp-specgrid__item--wide' : ''}`}>
              <dt>
                <span className="pdp-specgrid__icon">
                  <SpecIcon kind={row.icon} />
                </span>
                <span className="pdp-specgrid__label">{row.label}</span>
              </dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

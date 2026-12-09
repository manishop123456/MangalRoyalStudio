import type { JewelleryProductSpec } from '@mrs/shared';
import { DIAMOND_SHAPE_LABELS } from './diamond-shapes';

export interface SpecRow {
  label: string;
  value: string;
}

/** Shown when a piece has no verified specification. */
export const UNVERIFIED_SPEC_NOTE =
  'Metal purity, weight and diamond specifications are confirmed at enquiry.';

const titleCase = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const positive = (v: string | number | null | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Specification rows for the product page, built ONLY from verified data. Metal fields require
 * specificationVerified === true (unverified products carry placeholder defaults such as 18K / YELLOW_GOLD that
 * must never be shown). Diamond rows come from stored diamond components and only include the values that
 * exist. Returns [] when nothing is verified; the page then shows UNVERIFIED_SPEC_NOTE. Populates automatically
 * once real specification data is entered.
 */
export function verifiedSpecRows(product: JewelleryProductSpec): SpecRow[] {
  const rows: SpecRow[] = [];
  if (product.specificationVerified === true) {
    if (product.metalPurity) {
      rows.push({
        label: 'Metal',
        value: product.metalPurity === '950_PLATINUM' ? 'Platinum 950' : `${product.metalPurity} ${titleCase(product.metalType || 'Gold')}`,
      });
    }
    if (product.metalColor) rows.push({ label: 'Metal colour', value: titleCase(product.metalColor) });
    const gross = positive(product.grossWeightGrams);
    if (gross) rows.push({ label: 'Gross weight', value: `${gross} g` });
    const net = positive(product.netMetalWeightGrams);
    if (net) rows.push({ label: 'Net metal weight', value: `${net} g` });
    if (product.ringSize) rows.push({ label: 'Ring size', value: product.ringSize });

    (product.diamondComponents || []).forEach((d, i) => {
      const parts: string[] = [];
      if (d.stoneCount) parts.push(`${d.stoneCount} ${d.stoneCount === 1 ? 'stone' : 'stones'}`);
      if (d.shape) parts.push(DIAMOND_SHAPE_LABELS[String(d.shape).toUpperCase()] || titleCase(String(d.shape)));
      const ct = positive(d.totalCaratWeight);
      if (ct) parts.push(`${ct} ct`);
      const grade = [d.colorGrade, d.clarityGrade].filter(Boolean).join(' / ');
      if (grade) parts.push(grade);
      if (d.certification) parts.push(`${d.certification} certified`);
      if (parts.length > 0) {
        rows.push({ label: d.componentName || `Diamonds ${i + 1}`, value: parts.join(' · ') });
      }
    });
  }
  return rows;
}

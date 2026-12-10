import type { InvoiceSettings } from './account-store.js';

/**
 * Tax-invoice seller settings (admin-managed, never hard-coded) and invoice numbering.
 *
 * Until the owner enters the GSTIN, legal name and address from the GST certificate, invoices print
 * "GSTIN: pending" and switching Razorpay to live mode stays blocked (see invoiceSettingsGaps).
 */

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** GSTIN: 2-digit state code + PAN + entity number + 'Z' + check character (mod-36 checksum). */
export function isValidGstin(raw: string): boolean {
  const g = raw.trim().toUpperCase();
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const value = GSTIN_CHARS.indexOf(g[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(value / 36) + (value % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === g[14];
}

export const INVOICE_NUMBER_COUNTER = /\{0+1\}/;

export interface InvoiceSettingsInput {
  legalName: string;
  gstin: string;
  registeredAddress: string;
  state: string;
  stateCode: string;
  hsnCode: string;
  numberFormat: string;
}

/** Validates admin input. Empty GSTIN / legal name / address / state are allowed (= still pending). */
export function validateInvoiceSettings(input: InvoiceSettingsInput): { ok: true; value: InvoiceSettingsInput } | { ok: false; errors: Record<string, string> } {
  const value: InvoiceSettingsInput = {
    legalName: input.legalName.trim(),
    gstin: input.gstin.trim().toUpperCase(),
    registeredAddress: input.registeredAddress.trim(),
    state: input.state.trim(),
    stateCode: input.stateCode.trim(),
    hsnCode: input.hsnCode.trim(),
    numberFormat: input.numberFormat.trim(),
  };
  const errors: Record<string, string> = {};
  if (value.gstin && !isValidGstin(value.gstin)) errors.gstin = 'Not a valid GSTIN (15 characters, check digit must match).';
  if (value.stateCode && !/^[0-9]{2}$/.test(value.stateCode)) errors.stateCode = 'State code is 2 digits, e.g. 27 for Maharashtra.';
  if (value.gstin && value.stateCode && isValidGstin(value.gstin) && value.gstin.slice(0, 2) !== value.stateCode) {
    errors.stateCode = `State code must match the GSTIN's first two digits (${value.gstin.slice(0, 2)}).`;
  }
  if (!/^[0-9]{4}([0-9]{2}){0,2}$/.test(value.hsnCode)) errors.hsnCode = 'HSN code is 4, 6 or 8 digits.';
  if (!value.numberFormat.includes('{FY}') || !INVOICE_NUMBER_COUNTER.test(value.numberFormat)) {
    errors.numberFormat = 'Format must contain {FY} and a counter such as {0001}.';
  } else if (value.numberFormat.length > 40) {
    errors.numberFormat = 'Format is too long.';
  }
  for (const [key, max] of [['legalName', 200], ['registeredAddress', 500], ['state', 60]] as const) {
    if (value[key].length > max) errors[key] = `At most ${max} characters.`;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value };
}

/** What is still missing before tax invoices are complete (and before the live payment switch is allowed). */
export function invoiceSettingsGaps(s: Pick<InvoiceSettings, 'legalName' | 'gstin' | 'registeredAddress' | 'state' | 'stateCode'>): string[] {
  const gaps: string[] = [];
  if (!s.gstin || !isValidGstin(s.gstin)) gaps.push('GSTIN');
  if (!s.legalName.trim()) gaps.push('Legal name');
  if (!s.registeredAddress.trim()) gaps.push('Registered address');
  if (!s.state.trim() || !/^[0-9]{2}$/.test(s.stateCode)) gaps.push('State and state code');
  return gaps;
}

/** GSTIN as printed on an invoice. */
export function printedGstin(s: Pick<InvoiceSettings, 'gstin'>): string {
  return s.gstin && isValidGstin(s.gstin) ? s.gstin : 'pending';
}

/** Indian financial year of a date, in IST: 1 April 2026 - 31 March 2027 is "2026-27". */
export function fiscalYearOf(date: Date): string {
  const ist = new Date(date.getTime() + 330 * 60 * 1000);
  const year = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** MRS/{FY}/{0001} + (2026-27, 7) -> MRS/2026-27/0007. The counter width follows the pattern. */
export function formatInvoiceNumber(format: string, fiscalYear: string, counter: number): string {
  return format
    .replace('{FY}', fiscalYear)
    .replace(INVOICE_NUMBER_COUNTER, (token) => String(counter).padStart(token.length - 2, '0'));
}

/**
 * Resolve a product image URL against the configured API origin when the stored
 * value is a root-relative API path (e.g. `/api/public/product-images/...`).
 */
export function resolveProductImageUrl(url?: string | null, apiBaseOrOrigin?: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/')) {
    const origin = (apiBaseOrOrigin || '').trim().replace(/\/api(\/v1)?\/?$/, '').replace(/\/$/, '');
    return origin ? `${origin}${trimmed}` : trimmed;
  }
  return trimmed;
}

/** Indian Standard Time is UTC+05:30 with no daylight saving. */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** Today's calendar date in India as YYYY-MM-DD (used for <input type="date" min> and server validation). */
export function todayInIndia(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Validates a preferred appointment date: a real YYYY-MM-DD calendar date that is today or later in IST.
 * Returns an error message, or null when valid.
 */
export function validatePreferredDate(value: string, now: Date = new Date()): string | null {
  const v = (value || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return 'Please choose a preferred date.';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
    return 'Please choose a valid preferred date.';
  }
  if (v < todayInIndia(now)) return 'Preferred date cannot be in the past.';
  return null;
}

export const INDIAN_MOBILE_ERROR =
  'Please enter a valid 10-digit Indian mobile number (for example 98678 98400), optionally starting with +91 or 0.';

/**
 * Normalises an Indian mobile number to its 10 digits, or returns null if it is not one.
 * Accepts spaces, hyphens, dots and brackets, and an optional +91 / 91 / 0 prefix. Indian mobile numbers
 * start with 6, 7, 8 or 9.
 */
export function normalizeIndianMobile(value: string): string | null {
  const raw = (value || '').trim();
  if (!/^[+\d\s().-]+$/.test(raw)) return null;
  const hasPlus = raw.startsWith('+');
  let digits = raw.replace(/\D/g, '');
  if (hasPlus) {
    if (!digits.startsWith('91')) return null;
    digits = digits.slice(2);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

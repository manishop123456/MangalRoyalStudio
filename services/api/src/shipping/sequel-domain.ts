/**
 * Pure helpers for the Sequel integration: status mapping, date parsing, pickup-day rules, input validation.
 * No I/O here, so every rule is unit-tested without a network.
 */

export interface SequelTrackingEvent {
  code?: string;
  description: string;
  location: string | null;
  /** ISO timestamp, or null when Sequel's value could not be read. */
  at: string | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------------------------

/** Sequel's shipment_status codes in the order a docket normally moves through them. */
export const STATUS_RANK: Record<string, number> = {
  SCREATED: 0,
  SCHECKIN: 1,
  SPU: 1, // "Shipment Picked up" event code seen in tracking history
  SLINREC: 2,
  SLINORIN: 3,
  SLINDEST: 4,
  SDELASN: 5,
  SDELVD: 6,
};

export const CANCELLED = 'SCANCELLED';
export const FINAL_STATUSES = new Set(['SDELVD', CANCELLED]);

export const CUSTOMER_STATUS_LABEL: Record<string, string> = {
  SCREATED: 'Shipment booked',
  SCHECKIN: 'Picked up',
  SPU: 'Picked up',
  SLINREC: 'In transit',
  SLINORIN: 'In transit',
  SLINDEST: 'In transit',
  SDELASN: 'Out for delivery',
  SDELVD: 'Delivered',
  SCANCELLED: 'Cancelled',
};

export const customerStatusLabel = (code: string): string => CUSTOMER_STATUS_LABEL[code] ?? 'Shipment booked';
export const isFinalStatus = (code: string): boolean => FINAL_STATUSES.has(code);

/** The three milestones the customer is emailed about. */
export const NOTIFY_STATUSES = new Set(['SCHECKIN', 'SDELASN', 'SDELVD']);

const normaliseCode = (code: string): string => (code === 'SPU' ? 'SCHECKIN' : code);

/**
 * One status for the whole docket. Sequel sometimes returns an empty `shipment_status` while the event list is
 * populated, so the furthest event code counts too. Cancelled wins over everything.
 */
export function resolveShipmentStatus(reported: string, events: SequelTrackingEvent[]): string {
  const codes = [reported.trim().toUpperCase(), ...events.map((e) => (e.code || '').trim().toUpperCase())].filter(Boolean);
  if (codes.includes(CANCELLED)) return CANCELLED;
  let best = '';
  let bestRank = -1;
  for (const code of codes) {
    const rank = STATUS_RANK[code];
    if (rank !== undefined && rank > bestRank) {
      best = normaliseCode(code);
      bestRank = rank;
    }
  }
  return best;
}

/** A docket never moves backwards: ignore a poll that reports an earlier status than the one stored. */
export function advanceStatus(current: string, next: string): string {
  if (!next) return current;
  if (current === CANCELLED || current === 'SDELVD') return current;
  if (next === CANCELLED) return next;
  const cur = STATUS_RANK[current] ?? -1;
  const nxt = STATUS_RANK[next] ?? -1;
  return nxt >= cur ? next : current;
}

// ---------------------------------------------------------------------------------------------------------------
// Dates (Sequel works in IST and mixes formats)
// ---------------------------------------------------------------------------------------------------------------

const IST_OFFSET_MS = 5.5 * 3600_000;

/** "19-06-2017 20:00", "2017-02-27 12:26:00", "2017-02-27" (all IST) -> ISO UTC string, or null. */
export function parseSequelDateTime(value: string): string | null {
  const s = value.trim();
  if (!s) return null;
  let m = /^(\d{2})-(\d{2})-(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  let y: number, mo: number, d: number, h: number, mi: number, se: number;
  if (m) {
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    [h, mi, se] = [Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)];
  } else {
    m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
    if (!m) return null;
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    [h, mi, se] = [Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)];
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
  const utc = Date.UTC(y, mo - 1, d, h, mi, se) - IST_OFFSET_MS;
  const date = new Date(utc);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Wall-clock parts in IST for a given instant. */
export function istParts(now: Date): { date: string; weekday: number; minutes: number } {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const date = ist.toISOString().slice(0, 10);
  return { date, weekday: ist.getUTCDay(), minutes: ist.getUTCHours() * 60 + ist.getUTCMinutes() };
}

export const addDaysIso = (isoDate: string, days: number): string => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const WEEKDAY_CODES = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

/** "Mo, Tu, We, Th, Fr, Sa" -> set of weekday numbers (0 = Sunday). Empty/unreadable -> Monday to Saturday. */
export function parseAvailability(value: string | undefined): Set<number> {
  const days = new Set<number>();
  for (const part of (value || '').split(/[\s,]+/)) {
    const idx = WEEKDAY_CODES.findIndex((c) => c.toLowerCase() === part.slice(0, 2).toLowerCase());
    if (part && idx >= 0) days.add(idx);
  }
  return days.size ? days : new Set([1, 2, 3, 4, 5, 6]);
}

const toMinutes = (hhmm: string | undefined): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export interface PickupDay {
  /** YYYY-MM-DD (IST) */
  date: string;
  /** Sequel's booking option for the shipment/create call; null when the day is further out than tomorrow. */
  bookingDay: 'Today' | 'Tomorrow' | null;
}

/**
 * The next day a pickup can happen at the origin: today if it is a pickup day and the last call time has not
 * passed, otherwise the next pickup day. `availability` and `lastCallTime` come from checkServiceability(origin).
 */
export function nextPickupDay(now: Date, origin: { pickupAvailability?: string; lastCallTime?: string } = {}): PickupDay {
  const days = parseAvailability(origin.pickupAvailability);
  const { date, weekday, minutes } = istParts(now);
  const lastCall = toMinutes(origin.lastCallTime);
  const todayOk = days.has(weekday) && (lastCall === null || minutes < lastCall);
  if (todayOk) return { date, bookingDay: 'Today' };
  for (let i = 1; i <= 7; i += 1) {
    const candidate = addDaysIso(date, i);
    const wd = (weekday + i) % 7;
    if (days.has(wd)) return { date: candidate, bookingDay: i === 1 ? 'Tomorrow' : null };
  }
  return { date: addDaysIso(date, 1), bookingDay: 'Tomorrow' };
}

/** "Delivered by Mon, 22 Dec" style label (IST calendar day). */
export function formatDeliveryDate(iso: string): string {
  const ist = new Date(new Date(iso).getTime() + IST_OFFSET_MS);
  return ist.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

// ---------------------------------------------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------------------------------------------

export const SEQUEL_ADDRESS_LINE_MAX = 50;

export const PICKUP_SLOTS: readonly string[] = (() => {
  const slots: string[] = [];
  const pad = (n: number) => String(n).padStart(2, '0');
  for (let start = 8 * 60; start <= 22 * 60; start += 30) {
    const end = start + 60;
    slots.push(`${pad(Math.floor(start / 60))}:${pad(start % 60)}-${pad(Math.floor(end / 60))}:${pad(end % 60)}`);
  }
  return slots;
})();

export const isValidPincode = (value: string): boolean => /^[1-9][0-9]{5}$/.test(value);

/** Indian mobile as 10 digits (drops +91 / 0 prefixes); null if it is not one. */
export function normalisePhone(value: string): string | null {
  const digits = value.replace(/\D/g, '');
  const ten = digits.length > 10 ? digits.slice(-10) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

export interface AddressInput {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  pincode?: string;
}

/** Errors keyed by field. Sequel allows at most 50 characters on each address line. */
export function validateAddressLines(address: AddressInput): Record<string, string> {
  const errors: Record<string, string> = {};
  const line1 = (address.line1 ?? '').trim();
  const line2 = (address.line2 ?? '').trim();
  if (!line1) errors.line1 = 'Address line 1 is required.';
  else if (line1.length > SEQUEL_ADDRESS_LINE_MAX) {
    errors.line1 = `Address line 1 is ${line1.length} characters; the courier accepts at most ${SEQUEL_ADDRESS_LINE_MAX}.`;
  }
  if (line2.length > SEQUEL_ADDRESS_LINE_MAX) {
    errors.line2 = `Address line 2 is ${line2.length} characters; the courier accepts at most ${SEQUEL_ADDRESS_LINE_MAX}.`;
  }
  if (address.pincode !== undefined && !isValidPincode(address.pincode.trim())) {
    errors.pincode = 'Enter a valid 6-digit PIN code.';
  }
  return errors;
}

/** Sequel's toAddress has no city/state field: when line 2 is empty it carries "city, state" so the rider has both. */
export function consigneeLines(address: AddressInput): { address_line1: string; address_line2?: string } {
  const line1 = (address.line1 ?? '').trim();
  const line2 = (address.line2 ?? '').trim();
  if (line2) return { address_line1: line1, address_line2: line2 };
  const place = [address.city, address.state].map((v) => (v ?? '').trim()).filter(Boolean).join(', ');
  return place ? { address_line1: line1, address_line2: place.slice(0, SEQUEL_ADDRESS_LINE_MAX) } : { address_line1: line1 };
}

export interface BoxInput {
  boxNumber: string;
  lockNumber: string;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  grossWeightG: number;
}

export function validateBoxes(boxes: BoxInput[]): string[] {
  const errors: string[] = [];
  if (!boxes.length) errors.push('Add at least one package.');
  const seen = new Set<string>();
  boxes.forEach((b, i) => {
    const n = i + 1;
    if (!/^[A-Za-z0-9_\-/.]{1,30}$/.test(b.boxNumber)) errors.push(`Package ${n}: box number must be 1-30 letters, digits, - _ / or .`);
    if (seen.has(b.boxNumber.toLowerCase())) errors.push(`Package ${n}: box number ${b.boxNumber} is used twice; each must be unique.`);
    seen.add(b.boxNumber.toLowerCase());
    if (!/^[A-Za-z0-9_\-/.]{1,30}$/.test(b.lockNumber)) errors.push(`Package ${n}: lock number must be 1-30 letters, digits, - _ / or .`);
    for (const [label, v] of [
      ['length', b.lengthCm],
      ['breadth', b.breadthCm],
      ['height', b.heightCm],
    ] as const) {
      if (!(v > 0 && v <= 300)) errors.push(`Package ${n}: ${label} must be between 0 and 300 cm.`);
    }
    if (!(b.grossWeightG > 0 && b.grossWeightG <= 99_999)) errors.push(`Package ${n}: gross weight must be between 0 and 99,999 g.`);
  });
  return errors;
}

/** 1 carat = 0.2 g. */
export const GRAMS_PER_CARAT = 0.2;

/**
 * Weight declared to Sequel as net_weight: the jewellery weight without packaging (gold plus stones).
 * Uses the recorded total piece weight when present; otherwise net gold weight plus diamond carats converted
 * to grams. Returns null when neither is on record (the booking is then blocked, never guessed).
 * TEMPORARY RULE: the owner will confirm the final rule once Sequel answers.
 */
export function resolvePieceWeightG(spec: { grossWeightG?: number | null; netWeightG?: number | null; diamondTotalCarat?: number | null }): number | null {
  const positive = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (positive(spec.grossWeightG)) return spec.grossWeightG;
  if (positive(spec.netWeightG)) {
    const carats = positive(spec.diamondTotalCarat) ? spec.diamondTotalCarat : 0;
    return Math.round((spec.netWeightG + carats * GRAMS_PER_CARAT) * 1000) / 1000;
  }
  return null;
}

/** Sequel: "Net Weight should be between 1 and 9999" (grams). Rounded to 3 decimals so floating sums stay clean. */
export function checkNetWeight(grams: number): { ok: true; value: number } | { ok: false; message: string } {
  const value = Math.round(grams * 1000) / 1000;
  if (!(value >= 1 && value <= 9999)) {
    return { ok: false, message: `Total jewellery weight is ${value} g; the courier accepts 1 to 9,999 g.` };
  }
  return { ok: true, value };
}

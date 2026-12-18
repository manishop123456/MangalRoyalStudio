import { describe, expect, it } from 'vitest';
import {
  advanceStatus,
  checkNetWeight,
  resolvePieceWeightG,
  consigneeLines,
  customerStatusLabel,
  formatDeliveryDate,
  nextPickupDay,
  normalisePhone,
  parseAvailability,
  parseSequelDateTime,
  PICKUP_SLOTS,
  resolveShipmentStatus,
  validateAddressLines,
  validateBoxes,
} from './sequel-domain.js';

describe('status mapping', () => {
  it('maps Sequel codes to the customer labels', () => {
    expect(customerStatusLabel('SCREATED')).toBe('Shipment booked');
    expect(customerStatusLabel('SCHECKIN')).toBe('Picked up');
    for (const c of ['SLINREC', 'SLINORIN', 'SLINDEST']) expect(customerStatusLabel(c)).toBe('In transit');
    expect(customerStatusLabel('SDELASN')).toBe('Out for delivery');
    expect(customerStatusLabel('SDELVD')).toBe('Delivered');
    expect(customerStatusLabel('SCANCELLED')).toBe('Cancelled');
  });

  it('resolves the furthest event when shipment_status is empty, and lets cancelled win', () => {
    const ev = (code: string) => ({ code, description: '', location: null, at: null });
    expect(resolveShipmentStatus('', [ev('SCREATED'), ev('SPU')])).toBe('SCHECKIN');
    expect(resolveShipmentStatus('SLINREC', [ev('SCREATED'), ev('SDELVD')])).toBe('SDELVD');
    expect(resolveShipmentStatus('SLINREC', [ev('SCANCELLED')])).toBe('SCANCELLED');
    expect(resolveShipmentStatus('', [])).toBe('');
  });

  it('never moves a docket backwards, and final states stick', () => {
    expect(advanceStatus('SLINDEST', 'SCHECKIN')).toBe('SLINDEST');
    expect(advanceStatus('SCREATED', 'SDELASN')).toBe('SDELASN');
    expect(advanceStatus('SDELVD', 'SLINREC')).toBe('SDELVD');
    expect(advanceStatus('SCREATED', 'SCANCELLED')).toBe('SCANCELLED');
    expect(advanceStatus('SCANCELLED', 'SCHECKIN')).toBe('SCANCELLED');
    expect(advanceStatus('SCHECKIN', '')).toBe('SCHECKIN');
  });
});

describe('dates', () => {
  it('parses Sequel formats as IST', () => {
    expect(parseSequelDateTime('24-12-2026 20:00')).toBe('2026-12-24T14:30:00.000Z');
    expect(parseSequelDateTime('2026-12-19 11:05:00')).toBe('2026-12-19T05:35:00.000Z');
    expect(parseSequelDateTime('2026-12-19')).toBe('2026-12-18T18:30:00.000Z');
    expect(parseSequelDateTime('')).toBeNull();
    expect(parseSequelDateTime('soon')).toBeNull();
    expect(parseSequelDateTime('31-13-2026 10:00')).toBeNull();
  });

  it('formats the delivery day in IST', () => {
    expect(formatDeliveryDate('2026-12-24T14:30:00.000Z')).toMatch(/Thu.*24.*Dec/);
  });

  it('picks the next valid pickup day (Mon-Sat, call-time cut-off)', () => {
    const base = { pickupAvailability: 'Mo, Tu, We, Th, Fr, Sa', lastCallTime: '14:00' };
    // Fri 18 Dec 2026, 10:00 IST (04:30Z): still before the 14:00 cut-off -> today
    expect(nextPickupDay(new Date('2026-12-18T04:30:00Z'), base)).toEqual({ date: '2026-12-18', bookingDay: 'Today' });
    // Fri 15:00 IST: after the cut-off -> Saturday (tomorrow)
    expect(nextPickupDay(new Date('2026-12-18T09:30:00Z'), base)).toEqual({ date: '2026-12-19', bookingDay: 'Tomorrow' });
    // Sat after the cut-off: Sunday is not a pickup day -> Monday, further than "Tomorrow"
    expect(nextPickupDay(new Date('2026-12-19T09:30:00Z'), base)).toEqual({ date: '2026-12-21', bookingDay: null });
    // Sunday morning -> Monday
    expect(nextPickupDay(new Date('2026-12-20T04:30:00Z'), base)).toEqual({ date: '2026-12-21', bookingDay: 'Tomorrow' });
    // 23:30 IST on Friday is already past midnight UTC+? still Friday in IST -> Saturday
    expect(nextPickupDay(new Date('2026-12-18T18:00:00Z'), base).date).toBe('2026-12-19');
    // No data from Sequel: Monday to Saturday
    expect([...parseAvailability(undefined)].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe('address + box validation', () => {
  it('enforces 50 characters per address line', () => {
    expect(validateAddressLines({ line1: 'a'.repeat(50), line2: 'b'.repeat(50), pincode: '400057' })).toEqual({});
    const errors = validateAddressLines({ line1: 'a'.repeat(51), line2: 'b'.repeat(51), pincode: '400057' });
    expect(errors.line1).toContain('51');
    expect(errors.line2).toContain('51');
    expect(validateAddressLines({ line1: 'x', pincode: '12' }).pincode).toBeTruthy();
  });

  it('puts city and state on line 2 only when line 2 is empty, capped at 50', () => {
    expect(consigneeLines({ line1: '12 Lake Rd', line2: 'Flat 4', city: 'Pune', state: 'MH' })).toEqual({ address_line1: '12 Lake Rd', address_line2: 'Flat 4' });
    expect(consigneeLines({ line1: '12 Lake Rd', city: 'Pune', state: 'Maharashtra' })).toEqual({ address_line1: '12 Lake Rd', address_line2: 'Pune, Maharashtra' });
    expect(consigneeLines({ line1: 'x', city: 'c'.repeat(60), state: 's' }).address_line2).toHaveLength(50);
  });

  it('normalises Indian mobiles', () => {
    expect(normalisePhone('+91 98765 43210')).toBe('9876543210');
    expect(normalisePhone('098765-43210')).toBe('9876543210');
    expect(normalisePhone('12345')).toBeNull();
    expect(normalisePhone('5876543210')).toBeNull();
  });

  const box = { boxNumber: 'BX1', lockNumber: 'LK1', lengthCm: 10, breadthCm: 8, heightCm: 5, grossWeightG: 60 };
  it('validates boxes: unique numbers, positive sizes, at least one', () => {
    expect(validateBoxes([box])).toEqual([]);
    expect(validateBoxes([])).toHaveLength(1);
    expect(validateBoxes([box, { ...box }]).some((e) => /twice/.test(e))).toBe(true);
    expect(validateBoxes([{ ...box, lengthCm: 0 }]).length).toBeGreaterThan(0);
    expect(validateBoxes([{ ...box, boxNumber: 'bad box!' }]).length).toBeGreaterThan(0);
    expect(validateBoxes([{ ...box, grossWeightG: -1 }]).length).toBeGreaterThan(0);
  });

  it('keeps net weight within the courier range 1..9999 g', () => {
    expect(checkNetWeight(4.2)).toEqual({ ok: true, value: 4.2 });
    expect(checkNetWeight(0.5)).toMatchObject({ ok: false });
    expect(checkNetWeight(10_000)).toMatchObject({ ok: false });
    expect(checkNetWeight(0.1 + 0.2 + 1)).toEqual({ ok: true, value: 1.3 });
  });

  it('declares total piece weight when recorded, else net gold plus diamond carats at 0.2 g/ct', () => {
    expect(resolvePieceWeightG({ grossWeightG: 5.5, netWeightG: 4.2, diamondTotalCarat: 1.5 })).toBe(5.5);
    expect(resolvePieceWeightG({ grossWeightG: null, netWeightG: 4.2, diamondTotalCarat: 1.5 })).toBe(4.5);
    expect(resolvePieceWeightG({ netWeightG: 4.2 })).toBe(4.2);
    expect(resolvePieceWeightG({ grossWeightG: 0, netWeightG: 4.2, diamondTotalCarat: 0 })).toBe(4.2);
    expect(resolvePieceWeightG({ diamondTotalCarat: 1.5 })).toBeNull();
    expect(resolvePieceWeightG({})).toBeNull();
  });

  it('offers the 29 courier pickup slots from 08:00-09:00 to 22:00-23:00', () => {
    expect(PICKUP_SLOTS).toHaveLength(29);
    expect(PICKUP_SLOTS[0]).toBe('08:00-09:00');
    expect(PICKUP_SLOTS.at(-1)).toBe('22:00-23:00');
    expect(PICKUP_SLOTS).toContain('09:30-10:30');
  });
});

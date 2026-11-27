import { describe, expect, it } from 'vitest';
import { normalizeIndianMobile, todayInIndia, validatePreferredDate } from './utils.js';

describe('normalizeIndianMobile', () => {
  it.each([
    ['9867898400', '9867898400'],
    ['98678 98400', '9867898400'],
    ['+91 98678 98400', '9867898400'],
    ['+91-9867898400', '9867898400'],
    ['919867898400', '9867898400'],
    ['09867898400', '9867898400'],
    ['(+91) 90000 00000', '9000000000'],
  ])('accepts %s', (input, expected) => {
    expect(normalizeIndianMobile(input)).toBe(expected);
  });

  it.each(['', 'x', '12345', '986789840', '98678984001', '5867898400', '+1 9867898400', '0-22-2611-0000', 'call me'])(
    'rejects %s',
    (input) => {
      expect(normalizeIndianMobile(input)).toBeNull();
    }
  );
});

describe('preferred date (IST)', () => {
  // 27 Nov 2026 20:00 UTC is already 28 Nov 2026 01:30 in India.
  const lateUtc = new Date('2026-11-27T20:00:00Z');

  it('computes today in India, not UTC', () => {
    expect(todayInIndia(lateUtc)).toBe('2026-11-28');
    expect(todayInIndia(new Date('2026-11-27T10:00:00Z'))).toBe('2026-11-27');
  });

  it('allows today and future dates, rejects past and invalid ones', () => {
    expect(validatePreferredDate('2026-11-28', lateUtc)).toBeNull();
    expect(validatePreferredDate('2027-01-15', lateUtc)).toBeNull();
    expect(validatePreferredDate('2026-11-27', lateUtc)).toMatch(/past/);
    expect(validatePreferredDate('2026-02-30', lateUtc)).toMatch(/valid/);
    expect(validatePreferredDate('tomorrow', lateUtc)).toMatch(/choose/);
    expect(validatePreferredDate('', lateUtc)).toMatch(/choose/);
  });
});

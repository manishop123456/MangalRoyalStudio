import { describe, expect, it } from 'vitest';
import { parseLabFile } from './set-diamond-labs.js';

describe('set-diamond-labs parseLabFile', () => {
  it('reads SKU/lab pairs, ignores a header, upper-cases labs', () => {
    expect([...parseLabFile('SKU\tLAB\nSKUDRG00012\tigi\r\nSKUBGG00002\tSGL\n\n')]).toEqual([
      ['SKUDRG00012', 'IGI'],
      ['SKUBGG00002', 'SGL'],
    ]);
  });
  it('rejects an unknown lab, a duplicate SKU and malformed lines (never guesses a lab)', () => {
    expect(() => parseLabFile('SKUA\tGIA')).toThrow(/not one of/);
    expect(() => parseLabFile('SKUA\tIGI\nskua\tSGL')).toThrow(/twice/);
    expect(() => parseLabFile('SKUA')).toThrow(/expected/);
  });
});

import { describe, expect, it } from 'vitest';
import { inrExact, stoneGroups } from './PriceBreakupSection';

describe('price breakup helpers', () => {
  it('groups the stone list by shape and keeps carats when they add up to the priced total', () => {
    const groups = stoneGroups(
      [
        { shape: 'ROUND', pieces: 8, carat: '0.280' },
        { shape: 'MARQUISE', pieces: 16, carat: '1.030' },
        { shape: 'ROUND', pieces: 4, carat: '0.120' },
      ],
      1.43
    );
    expect(groups).toEqual([
      { shape: 'Round', pieces: 12, carat: 0.4 },
      { shape: 'Marquise', pieces: 16, carat: 1.03 },
    ]);
  });

  it('drops carats when the list disagrees with the total, skips placeholder notes, fixes the two misspellings', () => {
    const groups = stoneGroups(
      [
        { shape: 'MARUISE', pieces: 68, carat: '5.470' },
        { shape: 'ASCHER', pieces: 1, carat: '0.500' },
        { shape: 'PENDING' },
        { shape: 'WILL UPDATE AGAIN' },
        { shape: 'DGDM', pieces: 24, carat: '0.490' },
      ],
      7.27
    );
    expect(groups).toEqual([
      { shape: 'Marquise', pieces: 68, carat: null },
      { shape: 'Asscher', pieces: 1, carat: null },
      { shape: 'DGDM', pieces: 24, carat: null },
    ]);
  });

  it('shows paise only when present', () => {
    expect(inrExact('19839.00')).toBe('₹19,839');
    expect(inrExact('1509.48')).toBe('₹1,509.48');
  });
});

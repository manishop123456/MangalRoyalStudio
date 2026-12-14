import { describe, expect, it } from 'vitest';
import { completeTheLook, isAvailableToBuy, type LookProduct } from './complete-the-look.js';

const mk = (sku: string, category: string, extra: Partial<LookProduct> = {}): LookProduct => ({
  sku,
  category,
  status: 'ACTIVE',
  specificationVerified: true,
  metalPurity: '14K',
  metalColor: 'YELLOW_GOLD',
  metalColorStated: true,
  inventoryQuantity: 1,
  currentShopifyPriceInr: '30000',
  priceOnRequest: false,
  diamondComponents: [{ shape: 'ROUND', totalCaratWeight: '0.5' }],
  ...extra,
});

describe('completeTheLook', () => {
  const ring = mk('R1', 'Rings');
  const catalogue = [
    ring,
    mk('R2', 'Rings'),
    mk('E1', 'Earrings'),
    mk('E2', 'Earrings', { currentShopifyPriceInr: '31000' }),
    mk('P1', 'Pendants'),
    mk('B1', 'Bracelets'),
  ];

  it('never returns the same piece or the same category, and gives one piece per category first', () => {
    const out = completeTheLook(ring, catalogue);
    expect(out.map((p) => p.sku)).not.toContain('R1');
    expect(out.every((p) => p.category !== 'Rings')).toBe(true);
    expect(new Set(out.map((p) => p.category)).size).toBe(out.length);
    expect(out).toHaveLength(3);
  });

  it('prefers the better partner category (ring -> earrings, then pendants)', () => {
    expect(completeTheLook(ring, catalogue).map((p) => p.category)).toEqual(['Earrings', 'Pendants', 'Bracelets']);
  });

  it('skips sold, reserved-free, price-on-request and inactive pieces', () => {
    const sold = mk('E9', 'Earrings', { inventoryQuantity: 0 });
    const por = mk('E8', 'Earrings', { priceOnRequest: true });
    const draft = mk('E7', 'Earrings', { status: 'DRAFT' });
    expect([sold, por, draft].some(isAvailableToBuy)).toBe(false);
    const out = completeTheLook(ring, [ring, sold, por, draft, mk('P1', 'Pendants')]);
    expect(out.map((p) => p.sku)).toEqual(['P1']);
  });

  it('matches metal colour only from trusted data (hidden / unverified colours do not count)', () => {
    const white = mk('E_W', 'Earrings', { metalColor: 'WHITE_GOLD' });
    const yellow = mk('E_Y', 'Earrings', { metalColor: 'YELLOW_GOLD' });
    expect(completeTheLook(ring, [ring, white, yellow], 1)[0]!.sku).toBe('E_Y');
    const hiddenRing = mk('SKUDRG00012', 'Rings', { metalColor: 'WHITE_GOLD' });
    // the ring's colour is on the hidden list, so colour no longer decides: closest price then SKU does
    expect(completeTheLook(hiddenRing, [hiddenRing, white, yellow], 1)[0]!.sku).toBe('E_W');
  });

  it('ignores a placeholder colour that the workbook never stated', () => {
    const unstated = mk('E_U', 'Earrings', { metalColor: 'YELLOW_GOLD', metalColorStated: false });
    const white = mk('E_W2', 'Earrings', { metalColor: 'WHITE_GOLD', currentShopifyPriceInr: '30000' });
    const whiteRing = mk('R_W', 'Rings', { metalColor: 'WHITE_GOLD' });
    // the ring is white gold and stated; only the stated white-gold earrings may earn the colour bonus
    expect(completeTheLook(whiteRing, [whiteRing, unstated, white], 1)[0]!.sku).toBe('E_W2');
    const unstatedRing = mk('R_U', 'Rings', { metalColorStated: false });
    // an unstated colour on the ring means colour no longer decides; closest price then SKU does
    expect(completeTheLook(unstatedRing, [unstatedRing, white, unstated], 1)[0]!.sku).toBe('E_U');
  });

  it('is deterministic and handles an unknown category or an empty catalogue', () => {
    expect(completeTheLook(ring, catalogue)).toEqual(completeTheLook(ring, [...catalogue].reverse()));
    expect(completeTheLook(mk('X', 'Brooches'), catalogue, 2)).toHaveLength(2);
    expect(completeTheLook(ring, [ring])).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { safeNextPath } from './safe-next-path';

describe('safeNextPath (where sign-in returns to)', () => {
  it('keeps same-site paths', () => {
    expect(safeNextPath('/checkout')).toBe('/checkout');
    expect(safeNextPath('/products/ring?x=1')).toBe('/products/ring?x=1');
  });

  it('falls back to /account for anything that could leave the site', () => {
    for (const bad of [null, undefined, '', 'https://evil.example', '//evil.example', '/\\evil.example', 'checkout']) {
      expect(safeNextPath(bad)).toBe('/account');
    }
  });
});

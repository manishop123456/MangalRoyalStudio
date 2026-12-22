import { describe, expect, it } from 'vitest';
import { absoluteModelUrl, findModelEntry, is3dEnvEnabled, shouldShow3dButton, want3d } from './three-d';

const entry = { sku: 'SKUDRG00012', glb: '/api/v1/public/3d/SKUDRG00012.glb?v=1', poster: null };
const manifest = { models: [entry, { sku: 'SKUOFF', glb: '/x.glb', poster: null, show3d: false }, { sku: 'SKUNOGLB', poster: null }] };

describe('"View in 3D" button visibility', () => {
  it('flag off: hidden even with admin on and a model', () => {
    expect(shouldShow3dButton({ envEnabled: false, adminEnabled: true, entry })).toBe(false);
    expect(is3dEnvEnabled(undefined)).toBe(false);
    expect(is3dEnvEnabled('1')).toBe(false);
    expect(is3dEnvEnabled('true')).toBe(true);
  });

  it('admin off: hidden even with flag on and a model (and nothing is fetched)', () => {
    expect(shouldShow3dButton({ envEnabled: true, adminEnabled: false, entry })).toBe(false);
    expect(want3d(true, false)).toBe(false);
    expect(want3d(false, true)).toBe(false);
  });

  it('not in manifest: hidden', () => {
    const e = findModelEntry(manifest, 'SKUDRG99999');
    expect(e).toBeNull();
    expect(shouldShow3dButton({ envEnabled: true, adminEnabled: true, entry: e })).toBe(false);
    expect(findModelEntry({ broken: true }, 'SKUDRG00012')).toBeNull();
    expect(findModelEntry(manifest, null)).toBeNull();
  });

  it('show3d false: hidden', () => {
    const e = findModelEntry(manifest, 'SKUOFF');
    expect(e?.show3d).toBe(false);
    expect(shouldShow3dButton({ envEnabled: true, adminEnabled: true, entry: e })).toBe(false);
  });

  it('GLB missing: hidden', () => {
    const e = findModelEntry(manifest, 'SKUNOGLB');
    expect(e).not.toBeNull();
    expect(shouldShow3dButton({ envEnabled: true, adminEnabled: true, entry: e })).toBe(false);
  });

  it('all good: shown (SKU match is case-insensitive)', () => {
    const e = findModelEntry(manifest, 'skudrg00012');
    expect(shouldShow3dButton({ envEnabled: true, adminEnabled: true, entry: e })).toBe(true);
    expect(findModelEntry([entry], 'SKUDRG00012')?.glb).toBe(entry.glb);
  });

  it('builds browser URLs from the API base', () => {
    expect(absoluteModelUrl('/api/v1/public/3d/A.glb', '/api/v1')).toBe('/api/v1/public/3d/A.glb');
    expect(absoluteModelUrl('/api/v1/public/3d/A.glb', 'https://x.test/api/v1')).toBe('https://x.test/api/v1/public/3d/A.glb');
    expect(absoluteModelUrl('https://cdn.test/A.glb', '/api/v1')).toBe('https://cdn.test/A.glb');
  });
});

import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { invokeApp } from '../test-support/invoke-app.js';
import { buildPublicManifest, registerModelRoutes } from './model-routes.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mrs-3d-'));
const dir = path.join(root, '3d');
fs.mkdirSync(path.join(dir, 'posters'), { recursive: true });
const glb = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(200, 1)]);
fs.writeFileSync(path.join(dir, 'SKUA.glb'), glb);
fs.writeFileSync(path.join(dir, 'SKUB.glb'), glb);
fs.writeFileSync(path.join(dir, 'posters', 'SKUA.webp'), Buffer.alloc(100, 2));
fs.writeFileSync(
  path.join(dir, 'models.json'),
  JSON.stringify([
    { sku: 'SKUA', show3d: true },
    { sku: 'SKUB', show3d: false },
    { sku: 'SKUMISSING', show3d: true },
    { sku: '../etc/passwd', show3d: true },
    { sku: 'SKUA', show3d: true },
  ])
);

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('3D manifest', () => {
  it('lists only approved models whose GLB exists, with versioned URLs and poster', () => {
    const m = buildPublicManifest(dir);
    expect(m.map((e) => e.sku)).toEqual(['SKUA']);
    expect(m[0]?.glb).toMatch(/^\/api\/v1\/public\/3d\/SKUA\.glb\?v=[a-z0-9]+$/);
    expect(m[0]?.poster).toMatch(/^\/api\/v1\/public\/3d\/posters\/SKUA\.webp\?v=/);
  });

  it('accepts { models: [...] } and treats a missing or broken manifest as empty', () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'mrs-3d-b-'));
    expect(buildPublicManifest(other)).toEqual([]);
    fs.writeFileSync(path.join(other, 'models.json'), '{not json');
    expect(buildPublicManifest(other)).toEqual([]);
    fs.writeFileSync(path.join(other, 'models.json'), JSON.stringify({ models: [{ sku: 'X1', show3d: true }] }));
    fs.writeFileSync(path.join(other, 'X1.glb'), glb);
    expect(buildPublicManifest(other).map((e) => e.sku)).toEqual(['X1']);
    fs.rmSync(other, { recursive: true, force: true });
  });

  it('serves the manifest and rejects bad or missing files', async () => {
    const app = express();
    registerModelRoutes(app, root);
    const r = await invokeApp(app, { method: 'GET', url: '/api/public/3d/models.json' });
    expect(r.status).toBe(200);
    expect(r.body.models.map((e: { sku: string }) => e.sku)).toEqual(['SKUA']);
    expect(r.headers['cache-control']).toContain('max-age=300');
    expect((await invokeApp(app, { method: 'GET', url: '/api/public/3d/NOPE.glb' })).status).toBe(404);
    expect((await invokeApp(app, { method: 'GET', url: '/api/public/3d/models.txt' })).status).toBe(400);
    expect((await invokeApp(app, { method: 'GET', url: '/api/public/3d/posters/SKUA.glb' })).status).toBe(400);
    expect((await invokeApp(app, { method: 'GET', url: '/api/public/3d/..%2Fmodels.json' })).status).toBe(400);
  });
});

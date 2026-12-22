import fs from 'node:fs';
import path from 'node:path';
import type { Application, Request, Response } from 'express';

/**
 * 3D models for the product page ("View in 3D").
 *
 * One location only: `<PRODUCT_ASSETS_ROOT>/3d/` (already mounted read-only into the API container):
 *   3d/models.json          manifest written by the 3D pipeline (array, or { models: [...] })
 *   3d/<SKU>.glb            model
 *   3d/posters/<SKU>.webp   optional poster (png/jpg also accepted)
 *
 * The public manifest only lists entries that are approved (`show3d === true`) AND whose GLB actually exists,
 * so the storefront never shows a button for a model it cannot load. Nothing here is written to disk.
 */

export interface PublicModelEntry {
  sku: string;
  glb: string;
  poster: string | null;
}

const SKU_RE = /^[A-Za-z0-9_-]{1,64}$/;
const FILE_RE = /^([A-Za-z0-9_-]{1,64})\.(glb|webp|png|jpg|jpeg)$/;
const POSTER_EXTS = ['webp', 'png', 'jpg', 'jpeg'];
const MIME: Record<string, string> = {
  glb: 'model/gltf-binary',
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

function rawEntries(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray((raw as { models?: unknown }).models)) {
    return (raw as { models: unknown[] }).models;
  }
  return [];
}

function fileVersion(file: string): string {
  const st = fs.statSync(file);
  return `${Math.round(st.mtimeMs).toString(36)}${st.size.toString(36)}`;
}

/** Reads `<dir>/models.json` and returns the public, verified list. Missing or broken manifest = empty list. */
export function buildPublicManifest(dir: string, urlBase = '/api/v1/public/3d'): PublicModelEntry[] {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf8'));
  } catch {
    return [];
  }
  const out: PublicModelEntry[] = [];
  const seen = new Set<string>();
  for (const item of rawEntries(raw)) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    const sku = typeof e.sku === 'string' ? e.sku.trim() : '';
    if (!SKU_RE.test(sku) || seen.has(sku) || e.show3d !== true) continue;
    const glbPath = path.join(dir, `${sku}.glb`);
    if (!fs.existsSync(glbPath) || !fs.statSync(glbPath).isFile() || fs.statSync(glbPath).size < 64) continue;
    let poster: string | null = null;
    for (const ext of POSTER_EXTS) {
      const p = path.join(dir, 'posters', `${sku}.${ext}`);
      if (fs.existsSync(p)) {
        poster = `${urlBase}/posters/${sku}.${ext}?v=${fileVersion(p)}`;
        break;
      }
    }
    seen.add(sku);
    out.push({ sku, glb: `${urlBase}/${sku}.glb?v=${fileVersion(glbPath)}`, poster });
  }
  return out;
}

export function registerModelRoutes(app: Application, assetsRoot: string) {
  const dir = path.resolve(assetsRoot, '3d');
  let cache: { at: number; mtime: number; data: PublicModelEntry[] } | null = null;

  const manifest = (): PublicModelEntry[] => {
    let mtime = 0;
    try {
      mtime = fs.statSync(path.join(dir, 'models.json')).mtimeMs;
    } catch {
      mtime = -1;
    }
    if (cache && cache.mtime === mtime && Date.now() - cache.at < 60_000) return cache.data;
    const data = buildPublicManifest(dir);
    cache = { at: Date.now(), mtime, data };
    return data;
  };

  app.get('/api/public/3d/models.json', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ models: manifest() });
  });

  const serve = (sub: string) => (req: Request, res: Response) => {
    const name = String(req.params.file || '');
    const m = FILE_RE.exec(name);
    const isPoster = sub === 'posters';
    const ext = m?.[2] ?? '';
    if (!m || !MIME[ext] || (isPoster ? ext === 'glb' : ext !== 'glb')) {
      res.status(400).json({ error: 'INVALID_3D_PATH' });
      return;
    }
    const base = isPoster ? path.join(dir, 'posters') : dir;
    const file = path.join(base, name);
    if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.status(404).json({ error: 'MODEL_NOT_FOUND' });
      return;
    }
    // URLs carry ?v=<mtime+size>, so a replaced file gets a new URL: safe to cache for a year.
    res.setHeader('Content-Type', MIME[ext]);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(file, { headers: { 'Content-Type': MIME[ext] }, cacheControl: false });
  };

  app.get('/api/public/3d/posters/:file', serve('posters'));
  app.get('/api/public/3d/:file', serve(''));

  return { dir, manifest };
}

/**
 * "View in 3D" on product pages. The button appears only when ALL of these hold:
 *   1. NEXT_PUBLIC_ENABLE_3D === 'true' on this storefront build/runtime,
 *   2. the admin product-page setting show3dViewer is ON,
 *   3. the SKU is in the server's public 3D manifest (the API lists only approved models, show3d === true),
 *   4. that entry has a GLB URL (the API only lists models whose GLB file exists).
 * With 1 or 2 off nothing is fetched, so product pages pay nothing for the feature.
 */

export interface ModelEntry {
  sku: string;
  glb: string;
  poster: string | null;
  show3d?: boolean;
}

export interface Show3dInput {
  envEnabled: boolean;
  adminEnabled: boolean;
  entry: ModelEntry | null | undefined;
}

export const is3dEnvEnabled = (value: string | undefined = process.env.NEXT_PUBLIC_ENABLE_3D) => value === 'true';

/** Feature gates 1 and 2: whether the manifest is worth fetching at all. */
export function want3d(envEnabled: boolean, adminEnabled: boolean): boolean {
  return envEnabled === true && adminEnabled === true;
}

export function shouldShow3dButton({ envEnabled, adminEnabled, entry }: Show3dInput): boolean {
  if (!want3d(envEnabled, adminEnabled) || !entry) return false;
  if (entry.show3d === false) return false;
  return typeof entry.glb === 'string' && entry.glb.length > 0;
}

/** Finds a SKU in a manifest response ({ models: [...] } or a bare array). Anything malformed = null. */
export function findModelEntry(manifest: unknown, sku: string | null | undefined): ModelEntry | null {
  if (!sku) return null;
  const list = Array.isArray(manifest)
    ? manifest
    : manifest && typeof manifest === 'object' && Array.isArray((manifest as { models?: unknown }).models)
    ? (manifest as { models: unknown[] }).models
    : [];
  const want = sku.trim().toUpperCase();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    if (typeof e.sku !== 'string' || e.sku.trim().toUpperCase() !== want) continue;
    return {
      sku: e.sku,
      glb: typeof e.glb === 'string' ? e.glb : '',
      poster: typeof e.poster === 'string' ? e.poster : null,
      show3d: typeof e.show3d === 'boolean' ? e.show3d : undefined,
    };
  }
  return null;
}

let manifestPromise: Promise<unknown> | null = null;

/** One manifest fetch per page session; failures resolve to "no models" and are retried on the next page load. */
export function loadModelManifest(apiBase: string): Promise<unknown> {
  if (!manifestPromise) {
    manifestPromise = fetch(`${apiBase}/public/3d/models.json`)
      .then((r) => (r.ok ? r.json() : { models: [] }))
      .catch(() => {
        manifestPromise = null;
        return { models: [] };
      });
  }
  return manifestPromise;
}

/** Turns an API-relative URL (/api/v1/...) into one the browser can load from this storefront's API base. */
export function absoluteModelUrl(url: string, apiBase: string): string {
  if (/^https?:\/\//.test(url)) return url;
  const origin = apiBase.replace(/\/api(\/v1)?\/?$/, '');
  return `${origin}${url}`;
}

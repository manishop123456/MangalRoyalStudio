/**
 * Quality gate for generated style previews. The image model sometimes returns a picture with blank, perfectly flat
 * patches (usually at an edge, where an outpainted area was left empty). Real photographs, and even soft studio
 * backgrounds, always carry some noise or gradient, so a cell whose pixels are all (almost) identical is a defect.
 * Cheap: one downscale to 256x256 and a pass over 8x8 cells. Fails open when the image cannot be decoded.
 */
export interface PreviewCheck {
  ok: boolean;
  reason?: 'flat_area' | 'flat_edge';
  flatFraction: number;
  worstEdgeFraction: number;
}

const SIZE = 256;
const CELL = 8;
const CELLS = SIZE / CELL;
const EDGE = 3; // outer ring, in cells
export const MAX_FLAT_FRACTION = 0.07;
export const MAX_FLAT_EDGE_FRACTION = 0.6;

/** Pure part, testable without sharp: `rgb` is SIZE x SIZE x 3. */
export function analyseFlatness(rgb: Uint8Array | Buffer): PreviewCheck {
  const flat: boolean[] = new Array(CELLS * CELLS).fill(false);
  for (let cy = 0; cy < CELLS; cy++) {
    for (let cx = 0; cx < CELLS; cx++) {
      let lo = [255, 255, 255];
      let hi = [0, 0, 0];
      for (let y = 0; y < CELL; y++) {
        for (let x = 0; x < CELL; x++) {
          const i = ((cy * CELL + y) * SIZE + cx * CELL + x) * 3;
          for (let c = 0; c < 3; c++) {
            const v = rgb[i + c]!;
            if (v < lo[c]!) lo[c] = v;
            if (v > hi[c]!) hi[c] = v;
          }
        }
      }
      flat[cy * CELLS + cx] = hi.every((h, c) => h - lo[c]! <= 2);
    }
  }
  const frac = (pred: (cx: number, cy: number) => boolean) => {
    let n = 0;
    let f = 0;
    for (let cy = 0; cy < CELLS; cy++)
      for (let cx = 0; cx < CELLS; cx++)
        if (pred(cx, cy)) {
          n++;
          if (flat[cy * CELLS + cx]) f++;
        }
    return n ? f / n : 0;
  };
  const flatFraction = frac(() => true);
  const worstEdgeFraction = Math.max(
    frac((_x, y) => y < EDGE),
    frac((_x, y) => y >= CELLS - EDGE),
    frac((x) => x < EDGE),
    frac((x) => x >= CELLS - EDGE)
  );
  if (flatFraction > MAX_FLAT_FRACTION) return { ok: false, reason: 'flat_area', flatFraction, worstEdgeFraction };
  if (worstEdgeFraction > MAX_FLAT_EDGE_FRACTION) return { ok: false, reason: 'flat_edge', flatFraction, worstEdgeFraction };
  return { ok: true, flatFraction, worstEdgeFraction };
}

export async function checkPreviewImage(image: { mimeType: string; data: string }): Promise<PreviewCheck> {
  try {
    const sharp = (await import('sharp')).default;
    const { data } = await sharp(Buffer.from(image.data, 'base64'))
      .removeAlpha()
      .resize(SIZE, SIZE, { fit: 'fill' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return analyseFlatness(data);
  } catch {
    // Cannot analyse: do not block a customer's preview on our own tooling problem.
    console.warn(JSON.stringify({ event: 'STYLIST_PREVIEW_CHECK_UNAVAILABLE' }));
    return { ok: true, flatFraction: 0, worstEdgeFraction: 0 };
  }
}

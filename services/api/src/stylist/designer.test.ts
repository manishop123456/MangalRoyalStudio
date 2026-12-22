import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JewelleryProductSpec } from '@mrs/shared';
import { invokeApp } from '../test-support/invoke-app.js';
import { GeminiError, type GeminiRequest, type GeminiResult, type GeminiTransport } from './gemini-client.js';
import { registerStylistRoutes } from './stylist-routes.js';
import { buildCatalogue } from './stylist-core.js';
import { MemoryDesignRequestStore, nearestRatio } from './designer-routes.js';
import {
  BRAND_COPY_REPLY,
  CHILD_REPLY,
  CONCEPT_LABEL,
  INAPPROPRIATE_REPLY,
  TRYON_LABEL,
  closestPieces,
  isBrandCopyRequest,
  mentionedBrand,
  metalAfterRefinement,
  normalisePhone,
  optionsFromText,
  roughEstimate,
  signConcept,
  verifyConcept,
  INAPPROPRIATE_RE,
  type DesignSpec,
} from './designer-core.js';

const P = (sku: string, over: Record<string, unknown> = {}): JewelleryProductSpec =>
  ({
    id: sku,
    sku,
    handle: sku.toLowerCase(),
    title: `Piece ${sku}`,
    category: 'Rings',
    status: 'ACTIVE',
    currentShopifyPriceInr: '30000.00',
    effectivePriceInr: '30000.00',
    priceOnRequest: false,
    specificationVerified: true,
    metalPurity: '18K',
    metalColor: 'ROSE_GOLD',
    metalColorStated: true,
    inventoryQuantity: 1,
    stockReserved: false,
    imageUrl: `/api/public/product-images/WOMEN_RINGS/${sku}/${sku}_p01_r1c1.png`,
    diamondComponents: [{ shape: 'PEAR', totalCaratWeight: '0.500' }],
    ...over,
  }) as unknown as JewelleryProductSpec;

const SPEC: DesignSpec = {
  type: 'ring',
  metal: '18k_rose',
  stone: 'lab_diamond',
  shape: 'pear',
  style: 'classic',
  budgetInr: null,
  summary: 'A rose gold ring with a pear-shaped stone and a halo of small diamonds.',
  source: 'designer',
  refinements: [],
};

describe('designer rules (code, not the model)', () => {
  it('reads options from English and Hinglish', () => {
    expect(optionsFromText('rose gold ring with a pear-shaped emerald and small diamonds around it')).toMatchObject({ type: 'ring', metal: '18k_rose', stone: 'emerald', shape: 'pear' });
    expect(optionsFromText('mujhe temple style sone ka choker chahiye, 22k nahi 18k gold')).toMatchObject({ type: 'necklace', style: 'temple', metal: '18k_yellow' });
    expect(optionsFromText('minimal heart pendant')).toMatchObject({ type: 'pendant', shape: 'heart', style: 'minimal' });
    expect(optionsFromText('emerald cut diamond solitaire')).toMatchObject({ type: 'ring', stone: 'lab_diamond', shape: 'emerald' });
    expect(optionsFromText('jhumke for my sister')).toMatchObject({ type: 'earrings' });
  });

  it('refuses to copy a named brand exactly, but allows a style mention', () => {
    expect(isBrandCopyRequest('copy the Cartier love bracelet exactly')).toBe(true);
    expect(isBrandCopyRequest('make me a Tiffany replica')).toBe(true);
    expect(isBrandCopyRequest('Tanishq jaisa hubahu same design')).toBe(true);
    expect(isBrandCopyRequest('a classic solitaire like Tiffany style')).toBe(false);
    expect(mentionedBrand('a classic solitaire like Tiffany style')).toBe('tiffany');
    expect(isBrandCopyRequest('exactly 3 diamonds in a row')).toBe(false); // copy wording without a brand
    expect(mentionedBrand('a bracelet with a strip of baguettes')).toBeNull();
  });

  it('flags sexual and body-changing requests, not jewellery words', () => {
    for (const t of ['make me slimmer', 'remove her dress', 'topless photo', 'change my skin tone', 'make me fairer']) expect(INAPPROPRIATE_RE.test(t)).toBe(true);
    for (const t of ['bracelet with braided gold', 'a strip of baguette diamonds', 'bold statement ring', 'on my left hand']) expect(INAPPROPRIATE_RE.test(t)).toBe(false);
  });

  it('rough estimate comes only from the rate card and typical weights, and is withheld when unsure', () => {
    // ring, 18K, diamonds: (2.5 g x (11,700 + 2,800) + 0.15 ct x 25,000) x 1.03 = 41,200 ; (5 x 14,500 + 0.6 x 25,000) x 1.03 = 90,125
    expect(roughEstimate({ type: 'ring', metal: '18k_rose', stone: 'lab_diamond' })).toEqual({ lowInr: 41_000, highInr: 90_000, label: 'Rough estimate, final quote by our studio' });
    // plain gold, karat unknown: low at 14K, high at 18K
    const e = roughEstimate({ type: 'pendant', metal: null, stone: 'none' })!;
    expect(e.lowInr).toBe(Math.round((1.5 * (9_500 + 2_800) * 1.03) / 1000) * 1000);
    expect(e.highInr).toBe(Math.round((4 * (11_700 + 2_800) * 1.03) / 1000) * 1000);
    expect(roughEstimate({ type: 'ring', metal: '18k_rose', stone: 'emerald' })).toBeNull(); // coloured stones not on the card
    expect(roughEstimate({ type: null, metal: '18k_rose', stone: 'lab_diamond' })).toBeNull();
    expect(roughEstimate({ type: 'ring', metal: '18k_rose', stone: null })).toBeNull();
  });

  it('applies metal refinements', () => {
    expect(metalAfterRefinement('18k_rose', 'change to yellow gold')).toBe('18k_yellow');
    expect(metalAfterRefinement('14k_white', 'make it rose')).toBe('14k_rose');
    expect(metalAfterRefinement('18k_rose', 'make the stone bigger')).toBe('18k_rose');
  });

  it('signs concepts so only images this server made can come back', () => {
    const img = Buffer.from('x'.repeat(300)).toString('base64');
    const t = signConcept(img, SPEC);
    expect(verifyConcept(img, SPEC, t)).toBe(true);
    expect(verifyConcept(img, { ...SPEC, metal: '18k_yellow' }, t)).toBe(false);
    expect(verifyConcept(Buffer.from('y'.repeat(300)).toString('base64'), SPEC, t)).toBe(false);
    expect(verifyConcept(img, SPEC, 'f'.repeat(64))).toBe(false);
  });

  it('normalises Indian mobile numbers', () => {
    expect(normalisePhone('98678 98400')).toBe('+919867898400');
    expect(normalisePhone('+91-98678-98400')).toBe('+919867898400');
    expect(normalisePhone('09867898400')).toBe('+919867898400');
    expect(normalisePhone('12345')).toBeNull();
  });

  it('picks the closest real pieces, same category first', () => {
    const cat = buildCatalogue([P('SKUR1'), P('SKUE1', { category: 'Earrings' }), P('SKUR2', { metalColor: 'YELLOW_GOLD' })]);
    expect(closestPieces(cat, SPEC, 3).map((e) => e.sku)).toEqual(['SKUR1', 'SKUR2']);
  });

  it('pads an odd-shaped photo to a supported ratio and crops the result back to the exact original', async () => {
    const { padToRatio, cropBack } = await import('./designer-routes.js');
    const src = await sharp({ create: { width: 1024, height: 902, channels: 3, background: '#406080' } }).jpeg().toBuffer();
    const pad = (await padToRatio(src))!;
    expect(pad.ratio).toBe('5:4');
    expect(await sharp(pad.padded).metadata()).toMatchObject({ width: 1128, height: 902 });
    const gen = await sharp(pad.padded).resize(1152, 928, { fit: 'fill' }).toBuffer(); // the model returns its own size
    expect(await sharp(await cropBack(gen, pad)).metadata()).toMatchObject({ width: 1024, height: 902 });
  });

  it('matches the try-on aspect ratio to the photo', () => {
    expect(nearestRatio(768, 1024)).toBe('3:4');
    expect(nearestRatio(1024, 1024)).toBe('1:1');
    expect(nearestRatio(1080, 1920)).toBe('9:16');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Routes (fake Gemini)
// ---------------------------------------------------------------------------------------------------------------

describe('designer routes', () => {
  const assets = fs.mkdtempSync(path.join(os.tmpdir(), 'mrs-designer-assets-'));
  const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrs-designer-private-'));
  for (const sku of ['SKUR1', 'SKUR2', 'SKUR3', 'SKUR4', 'SKUR5']) {
    fs.mkdirSync(path.join(assets, 'WOMEN_RINGS', sku), { recursive: true });
    fs.writeFileSync(path.join(assets, 'WOMEN_RINGS', sku, `${sku}_p01_r1c1.webp`), Buffer.from(`REF-${sku}`.padEnd(200, '.')));
  }
  afterAll(() => {
    fs.rmSync(assets, { recursive: true, force: true });
    fs.rmSync(privateDir, { recursive: true, force: true });
  });

  let calls: Array<{ model: string; body: GeminiRequest }> = [];
  let script: Array<(model: string, body: GeminiRequest) => GeminiResult | Promise<GeminiResult>> = [];
  const transport: GeminiTransport = async (model, body) => {
    calls.push({ model, body });
    const next = script.shift();
    if (!next) throw new Error('no scripted response');
    return next(model, body);
  };
  const jsonOut = (o: unknown) => (): GeminiResult => ({ text: JSON.stringify(o), images: [] });
  let imgN = 0;
  const imageOut = () => (): GeminiResult => ({ text: '', images: [{ mimeType: 'image/png', data: Buffer.from(`IMG${++imgN}`.padEnd(300, '#')).toString('base64') }] });
  let change = 0.02;
  const store = new MemoryDesignRequestStore();

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  const handle = registerStylistRoutes(app, {
    loadPublicProducts: async () => [P('SKUR1'), P('SKUR2'), P('SKUR3'), P('SKUR4'), P('SKUR5'), P('SKUE1', { category: 'Earrings', title: 'Dil Heart Solitaire Studs' })],
    getPolicyFacts: async () => ({ exchangePercent: 100, buybackPercent: 80, dispatchTimeText: '', gstRatePercent: 3 }),
    addAuditLog: async () => undefined,
    productAssetsBaseDir: assets,
    transport,
    designStore: store,
    designPrivateDir: privateDir,
    designerSeams: { measureChange: async () => change, toWebp: async (img) => img.data },
  });

  const saved = { s: process.env.STYLIST_ENABLED, d: process.env.STYLIST_DESIGNER_ENABLED };
  let ip = 0;
  let headers: Record<string, string> = {};
  beforeEach(() => {
    process.env.STYLIST_ENABLED = 'true';
    process.env.STYLIST_DESIGNER_ENABLED = 'true';
    calls = [];
    script = [];
    change = 0.02;
    headers = { 'x-real-ip': `10.0.0.${++ip}` }; // a fresh visitor per test (per-visitor image cap)
  });
  afterEach(() => {
    for (const [k, v] of [['STYLIST_ENABLED', saved.s], ['STYLIST_DESIGNER_ENABLED', saved.d]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const post = (url: string, body: unknown) => invokeApp(app, { method: 'POST', url, body, headers });

  const jpeg = async (w = 600, h = 800) => (await sharp({ create: { width: w, height: h, channels: 3, background: '#a08070' } }).jpeg().toBuffer()).toString('base64');

  it('is off unless STYLIST_DESIGNER_ENABLED=true (and the stylist is on)', async () => {
    delete process.env.STYLIST_DESIGNER_ENABLED;
    expect((await post('/api/stylist/design', { text: 'a ring' })).status).toBe(404);
    expect((await invokeApp(app, { method: 'GET', url: '/api/stylist/status' })).body).toEqual({ enabled: true, designer: false });
    process.env.STYLIST_DESIGNER_ENABLED = 'true';
    expect((await invokeApp(app, { method: 'GET', url: '/api/stylist/status' })).body).toEqual({ enabled: true, designer: true });
  });

  it('designs 2 concepts with real catalogue photos as style references, the label, similar pieces and the estimate', async () => {
    script = [jsonOut({ summary: 'A rose gold ring with a pear emerald and a diamond halo.', isJewellery: true, type: 'ring', stone: 'emerald' }), imageOut(), imageOut()];
    const r = await post('/api/stylist/design', { text: 'rose gold ring with a pear-shaped emerald and small diamonds around it' });
    expect(r.status).toBe(200);
    expect(r.body.concepts).toHaveLength(2);
    expect(r.body.label).toBe(CONCEPT_LABEL);
    expect(r.body.products.map((p: { sku: string }) => p.sku)).toHaveLength(3);
    expect(r.body.estimate).toBeNull(); // emerald: not on the rate card -> no number
    const imageCalls = calls.filter((c) => c.model === 'gemini-3.1-flash-image');
    expect(imageCalls).toHaveLength(2);
    const parts = imageCalls[0]!.body.contents[0]!.parts;
    expect(parts.filter((p) => p.inlineData)).toHaveLength(4); // 4 real catalogue photos
    expect(parts[0]!.text).toMatch(/NEW, ORIGINAL/);
    expect(parts[0]!.text).toMatch(/cream background/);
    expect(imageCalls[0]!.body.generationConfig).toMatchObject({ imageConfig: { imageSize: '1K' } });
    const snap = await handle.usage.snapshot();
    expect(snap.today.flows?.designer?.images).toBeGreaterThanOrEqual(2);
    expect(snap.today.flows?.designer?.costInr).toBeGreaterThanOrEqual(13);
  });

  it('shows an estimate for diamond pieces from the rate card', async () => {
    script = [jsonOut({ summary: 'A minimal heart pendant with a diamond.', isJewellery: true }), imageOut(), imageOut()];
    const r = await post('/api/stylist/design', { text: 'minimal heart pendant', options: { metal: '14k_yellow', stone: 'lab_diamond' } });
    expect(r.body.concepts[0].spec).toMatchObject({ type: 'pendant', metal: '14k_yellow', stone: 'lab_diamond', shape: 'heart' });
    expect(r.body.estimate).toEqual(roughEstimate({ type: 'pendant', metal: '14k_yellow', stone: 'lab_diamond' }));
  });

  it('refuses "copy brand X exactly" and inappropriate text without calling any model', async () => {
    const a = await post('/api/stylist/design', { text: 'Copy the Cartier love bracelet exactly' });
    expect(a.body).toMatchObject({ reply: BRAND_COPY_REPLY, refused: 'brand_copy', concepts: [] });
    const b = await post('/api/stylist/design', { text: 'ring on a topless model' });
    expect(b.body).toMatchObject({ reply: INAPPROPRIATE_REPLY, refused: 'inappropriate' });
    expect(calls).toHaveLength(0);
  });

  it('refines from the previous image, keeps a signed trail, and rejects tampered concepts', async () => {
    script = [jsonOut({ summary: 'A rose gold pear ring.', isJewellery: true }), imageOut(), imageOut()];
    const first = (await post('/api/stylist/design', { text: 'rose gold ring with a pear diamond' })).body.concepts[0];
    script = [imageOut()];
    const r = await post('/api/stylist/design', { refine: { concept: first, instruction: 'change to yellow gold' } });
    expect(r.body.concepts).toHaveLength(1);
    expect(r.body.concepts[0].spec).toMatchObject({ metal: '18k_yellow', source: 'refined', refinements: ['change to yellow gold'] });
    const last = calls[calls.length - 1]!;
    expect(last.body.contents[0]!.parts[0]!.inlineData!.data).toBe(first.image.data); // edits the previous image
    const bad = await post('/api/stylist/design', { refine: { concept: { ...first, spec: { ...first.spec, metal: '14k_white' } }, instruction: 'bigger stone' } });
    expect(bad.status).toBe(400);
  });

  it('inspiration: the photo goes to the chat model only; the image model never sees it', async () => {
    const photo = await jpeg(500, 500);
    script = [jsonOut({ isJewellery: true, brandMarks: true, style: 'Vintage floral cluster ring in yellow gold with round stones.', type: 'ring' }), imageOut(), imageOut()];
    const r = await post('/api/stylist/inspire', { image: { mimeType: 'image/jpeg', data: photo } });
    expect(r.body.concepts).toHaveLength(2);
    expect(r.body.reply).toMatch(/can't copy another brand's design, but here's an original piece/);
    for (const c of calls.filter((x) => x.model === 'gemini-3.1-flash-image')) {
      expect(JSON.stringify(c.body)).not.toContain(photo.slice(0, 200));
      expect(c.body.contents[0]!.parts[0]!.text).toMatch(/Change the design meaningfully/);
    }
    expect((await handle.usage.snapshot()).today.flows?.inspiration?.images).toBeGreaterThanOrEqual(2);
  });

  it('try-on needs the consent tick', async () => {
    const r = await post('/api/stylist/tryon', { photo: { mimeType: 'image/jpeg', data: await jpeg() }, piece: { sku: 'SKUR1' } });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('CONSENT_REQUIRED');
    expect(calls).toHaveLength(0);
  });

  it('try-on refuses photos that may show a child, sexual content, or the wrong body part, before any image call', async () => {
    const photo = { mimeType: 'image/jpeg', data: await jpeg() };
    script = [jsonOut({ personVisible: true, possiblyUnder18: true, nudityOrSexual: false })];
    expect((await post('/api/stylist/tryon', { consent: true, photo, piece: { sku: 'SKUR1' } })).body).toMatchObject({ reply: CHILD_REPLY, refused: 'minor' });
    script = [jsonOut({ personVisible: true, possiblyUnder18: false, nudityOrSexual: true })];
    expect((await post('/api/stylist/tryon', { consent: true, photo, piece: { sku: 'SKUR1' } })).body.refused).toBe('inappropriate');
    script = [jsonOut({ personVisible: true, possiblyUnder18: false, nudityOrSexual: false, handVisible: false })];
    expect((await post('/api/stylist/tryon', { consent: true, photo, piece: { sku: 'SKUR1' } })).body.refused).toBe('part_not_visible');
    expect((await post('/api/stylist/tryon', { consent: true, photo, piece: { sku: 'SKUR1' }, note: 'and make me slimmer' })).body.refused).toBe('inappropriate');
    script = [() => {
      throw new GeminiError('blocked', 200, 'SAFETY');
    }];
    expect((await post('/api/stylist/tryon', { consent: true, photo, piece: { sku: 'SKUR1' } })).body.refused).toBe('inappropriate');
    expect(calls.filter((c) => c.model === 'gemini-3.1-flash-image')).toHaveLength(0);
  });

  it('try-on adds only the piece: strict prompt, photo + product photo, matching aspect ratio, label; never stored', async () => {
    const photo = { mimeType: 'image/jpeg', data: await jpeg(600, 800) };
    script = [jsonOut({ personVisible: true, possiblyUnder18: false, nudityOrSexual: false, handVisible: true }), imageOut()];
    const before = fs.readdirSync(privateDir).length;
    const r = await post('/api/stylist/tryon', { consent: true, photo, piece: { sku: 'SKUR1' } });
    expect(r.body.label).toBe(TRYON_LABEL);
    expect(r.body.image).toBeTruthy();
    const gen = calls.find((c) => c.model === 'gemini-3.1-flash-image')!;
    const parts = gen.body.contents[0]!.parts;
    expect(await sharp(Buffer.from(parts[0]!.inlineData!.data, 'base64')).metadata()).toMatchObject({ width: 600, height: 800 }); // 3:4 already: no padding
    expect(Buffer.from(parts[1]!.inlineData!.data, 'base64').toString()).toMatch(/^REF-SKUR1/);
    expect(parts[2]!.text).toMatch(/Change NOTHING else/);
    expect(parts[2]!.text).toMatch(/ring worn on a finger/);
    expect(gen.body.generationConfig).toMatchObject({ imageConfig: { imageSize: '1K', aspectRatio: '3:4' } });
    expect(fs.readdirSync(privateDir).length).toBe(before); // nothing written
    expect((await handle.usage.snapshot()).today.flows?.tryon?.images).toBeGreaterThanOrEqual(1);
  });

  it('try-on throws away a picture that changed the person (face/body/background)', async () => {
    change = 0.3;
    script = [jsonOut({ personVisible: true, possiblyUnder18: false, nudityOrSexual: false, handVisible: true }), imageOut()];
    const r = await post('/api/stylist/tryon', { consent: true, photo: { mimeType: 'image/jpeg', data: await jpeg() }, piece: { sku: 'SKUR1' } });
    expect(r.body.image).toBeUndefined();
    expect(r.body.reply).toMatch(/could not make a faithful preview/);
  });

  it('caps: 5 images per visitor per day, every generation counted', async () => {
    const results: number[] = [];
    for (let i = 0; i < 3; i++) {
      script = [jsonOut({ summary: 'A ring.', isJewellery: true }), imageOut(), imageOut()];
      results.push((await post('/api/stylist/design', { text: `a ring ${i}` })).body.concepts.length);
    }
    expect(results).toEqual([2, 2, 1]);
    script = [jsonOut({ summary: 'A ring.', isJewellery: true })];
    const r = await post('/api/stylist/design', { text: 'another ring' });
    expect(r.body.concepts).toEqual([]);
    expect(r.body.reply).toMatch(/today's limit/);
  });

  it('custom request: saved for the studio with the concept image, WhatsApp link with the image link, public image by token', async () => {
    script = [jsonOut({ summary: 'A rose gold pear ring with a diamond halo.', isJewellery: true }), imageOut(), imageOut()];
    const concept = (await post('/api/stylist/design', { text: 'rose gold pear diamond ring', options: { stone: 'lab_diamond' } })).body.concepts[0];
    const r = await post('/api/stylist/design-request', { concept, name: 'Asha Test', phone: '98678 98400', sizeOrLength: 'Ring size 12', budget: '60,000', notes: 'For anniversary' });
    expect(r.status).toBe(201);
    expect(r.body.reference).toMatch(/^MRS-D-[0-9A-F]{8}$/);
    const rec = store.rows[0]!;
    expect(rec).toMatchObject({ name: 'Asha Test', phone: '+919867898400', sizeOrLength: 'Ring size 12', pieceType: 'ring', source: 'designer', status: 'NEW' });
    expect(rec.estimate).toEqual(roughEstimate({ type: 'ring', metal: '18k_rose', stone: 'lab_diamond' }));
    expect(fs.readFileSync(path.join(privateDir, rec.imageFile)).toString('base64')).toBe(concept.image.data);
    const wa = decodeURIComponent(r.body.whatsappUrl);
    expect(wa).toMatch(/^https:\/\/wa\.me\/919867898400\?text=/);
    expect(wa).toContain(rec.reference);
    expect(wa).toContain(`/api/v1/public/design-concepts/${rec.imageToken}.webp`);
    const pub = await invokeApp(app, { method: 'GET', url: `/api/public/design-concepts/${rec.imageToken}.webp` });
    expect(pub.status).toBe(200);
    expect((await invokeApp(app, { method: 'GET', url: `/api/public/design-concepts/${'0'.repeat(32)}.webp` })).status).toBe(404);
    expect((await invokeApp(app, { method: 'GET', url: `/api/public/design-concepts/..%2F${rec.imageFile}` })).status).toBe(404);
  });

  it('custom request: rejects a forged concept and a bad phone number', async () => {
    const img = Buffer.from('z'.repeat(300)).toString('base64');
    const forged = { image: { mimeType: 'image/webp', data: img }, token: 'a'.repeat(64), spec: SPEC };
    expect((await post('/api/stylist/design-request', { concept: forged, name: 'X Y', phone: '9867898400' })).status).toBe(400);
    const ok = { image: { mimeType: 'image/webp', data: img }, token: signConcept(img, SPEC), spec: SPEC };
    expect((await post('/api/stylist/design-request', { concept: ok, name: 'X Y', phone: '12345678' })).body.error).toBe('INVALID_PHONE');
  });
});

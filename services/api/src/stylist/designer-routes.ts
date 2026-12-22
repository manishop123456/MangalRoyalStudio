/**
 * "Design with AI" inside the AI Stylist (public paths /api/v1/stylist/*):
 *
 *   POST /api/stylist/design          { text?, options?, refine? }        -> 2 concepts (or 1 refined concept)
 *   POST /api/stylist/inspire         { image, text?, options? }          -> 2 ORIGINAL concepts inspired by a photo
 *   POST /api/stylist/tryon           { consent: true, photo, piece }     -> the customer's photo with ONLY the piece added
 *   POST /api/stylist/design-request  { concept, name, phone, ... }       -> saved for the studio (admin) + WhatsApp link
 *   GET  /api/public/design-concepts/:token.webp                         -> concept image of a saved request (unguessable link)
 *
 * Privacy: customer photos (try-on, inspiration) are only held in memory for the request, sent to Google's model and
 * dropped; they are never written to disk, logged, cached or stored. Only concept images (made by us) are kept, and
 * only when the customer asks the studio to make the design.
 *
 * Concepts are not stored while the customer plays with them: each comes back with an HMAC token over its image and
 * spec, so a refinement, try-on or request can only use an image this server made.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { createRateLimiter } from '../middleware/auth.js';
import { escapeHtml, renderEmail, sendEmail, storeNotifyAddress } from '../services/mailer.js';
import { GeminiError, type GeminiPart, type GeminiRequest, type GeminiResult, type GeminiTransport } from './gemini-client.js';
import type { CatalogueEntry } from './stylist-core.js';
import { wearInstruction } from './stylist-core.js';
import type { ImageFlow, StylistUsageTracker } from './usage-tracker.js';
import { visitorKey } from './usage-tracker.js';
import {
  BRAND_COPY_REPLY,
  BRAND_SIMILAR_NOTE,
  CHILD_REPLY,
  CONCEPT_LABEL,
  INAPPROPRIATE_REPLY,
  INAPPROPRIATE_RE,
  METALS,
  NOT_PERSON_REPLY,
  PIECE_TYPES,
  SHAPES,
  STONES,
  STYLES,
  TRYON_LABEL,
  asMetal,
  asShape,
  asStone,
  asStyle,
  asType,
  closestPieces,
  designPrompt,
  isBrandCopyRequest,
  mentionedBrand,
  metalAfterRefinement,
  neededPart,
  normalisePhone,
  optionsFromText,
  refinePrompt,
  roughEstimate,
  signConcept,
  specWords,
  tryOnPrompt,
  typeOfCatalogueEntry,
  verifyConcept,
  wearForType,
  type DesignSpec,
} from './designer-core.js';

export const designerImageModel = (env: NodeJS.ProcessEnv = process.env): string => env.STYLIST_DESIGN_IMAGE_MODEL?.trim() || 'gemini-3.1-flash-image';
export const designerEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.STYLIST_DESIGNER_ENABLED === 'true';

// --------------------------------------------------------------------------- request store

export interface DesignRequestRecord {
  id: string;
  reference: string;
  imageToken: string;
  imageFile: string;
  name: string;
  phone: string;
  sizeOrLength: string | null;
  budgetText: string | null;
  notes: string | null;
  pieceType: string | null;
  source: string;
  description: string;
  options: Record<string, unknown>;
  estimate: { lowInr: number; highInr: number; label: string } | null;
  status: string;
  createdAt: string;
}
export type NewDesignRequest = Omit<DesignRequestRecord, 'status' | 'createdAt'>;
export const DESIGN_REQUEST_STATUSES = ['NEW', 'CONTACTED', 'QUOTED', 'CLOSED'] as const;

export interface DesignRequestStore {
  create(r: NewDesignRequest): Promise<DesignRequestRecord>;
  list(limit: number): Promise<DesignRequestRecord[]>;
  get(id: string): Promise<DesignRequestRecord | null>;
  byToken(token: string): Promise<DesignRequestRecord | null>;
  setStatus(id: string, status: string): Promise<DesignRequestRecord | null>;
}

export class MemoryDesignRequestStore implements DesignRequestStore {
  readonly rows: DesignRequestRecord[] = [];
  async create(r: NewDesignRequest) {
    const row = { ...r, status: 'NEW', createdAt: new Date().toISOString() };
    this.rows.unshift(row);
    return row;
  }
  async list(limit: number) {
    return this.rows.slice(0, limit);
  }
  async get(id: string) {
    return this.rows.find((r) => r.id === id) ?? null;
  }
  async byToken(token: string) {
    return this.rows.find((r) => r.imageToken === token) ?? null;
  }
  async setStatus(id: string, status: string) {
    const r = this.rows.find((x) => x.id === id);
    if (r) r.status = status;
    return r ?? null;
  }
}

// Minimal structural type of the Prisma delegate, so this module does not depend on the generated client's types.
interface PrismaLike {
  customDesignRequest: {
    create(args: { data: Record<string, unknown> }): Promise<any>;
    findMany(args: Record<string, unknown>): Promise<any[]>;
    findUnique(args: { where: Record<string, unknown> }): Promise<any | null>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<any>;
  };
}
const fromRow = (r: any): DesignRequestRecord => ({
  ...r,
  options: (r.options ?? {}) as Record<string, unknown>,
  estimate: (r.estimate ?? null) as DesignRequestRecord['estimate'],
  createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
});
export function prismaDesignRequestStore(prisma: PrismaLike): DesignRequestStore {
  return {
    create: async (r) => fromRow(await prisma.customDesignRequest.create({ data: { ...r, estimate: r.estimate ?? undefined } })),
    list: async (limit) => (await prisma.customDesignRequest.findMany({ orderBy: { createdAt: 'desc' }, take: limit })).map(fromRow),
    get: async (id) => {
      const r = await prisma.customDesignRequest.findUnique({ where: { id } });
      return r ? fromRow(r) : null;
    },
    byToken: async (imageToken) => {
      const r = await prisma.customDesignRequest.findUnique({ where: { imageToken } });
      return r ? fromRow(r) : null;
    },
    setStatus: async (id, status) => {
      const r = await prisma.customDesignRequest.findUnique({ where: { id } });
      if (!r) return null;
      return fromRow(await prisma.customDesignRequest.update({ where: { id }, data: { status } }));
    },
  };
}

// --------------------------------------------------------------------------- validation

const Base64Image = (mimes: [string, ...string[]], maxChars: number) =>
  z.object({ mimeType: z.enum(mimes), data: z.string().min(100).max(maxChars).regex(/^[A-Za-z0-9+/=]+$/) }).strict();

const Options = z
  .object({
    type: z.enum(PIECE_TYPES).optional(),
    metal: z.enum(METALS).optional(),
    stone: z.enum(STONES).optional(),
    shape: z.enum(SHAPES).optional(),
    style: z.enum(STYLES).optional(),
    budgetInr: z.number().int().min(1000).max(10_000_000).optional(),
  })
  .strict();

const Spec = z
  .object({
    type: z.enum(PIECE_TYPES).nullable(),
    metal: z.enum(METALS).nullable(),
    stone: z.enum(STONES).nullable(),
    shape: z.enum(SHAPES).nullable(),
    style: z.enum(STYLES).nullable(),
    budgetInr: z.number().int().nullable(),
    summary: z.string().max(900),
    source: z.enum(['designer', 'inspiration', 'refined']),
    refinements: z.array(z.string().max(200)).max(8),
  })
  .strict();

const Concept = z
  .object({ id: z.string().max(64).optional(), image: Base64Image(['image/webp'], 2_800_000), token: z.string().regex(/^[0-9a-f]{64}$/), spec: Spec })
  .strict();

const DesignBody = z
  .object({
    text: z.string().trim().max(500).optional(),
    options: Options.optional(),
    refine: z.object({ concept: Concept, instruction: z.string().trim().min(2).max(200) }).strict().optional(),
  })
  .strict();

const InspireBody = z
  .object({ image: Base64Image(['image/jpeg', 'image/png', 'image/webp'], 2_000_000), text: z.string().trim().max(300).optional(), options: Options.optional() })
  .strict();

const TryOnBody = z
  .object({
    consent: z.literal(true),
    photo: Base64Image(['image/jpeg', 'image/png', 'image/webp'], 2_000_000),
    piece: z.union([z.object({ sku: z.string().trim().min(3).max(40) }).strict(), z.object({ concept: Concept }).strict()]),
    note: z.string().trim().max(120).optional(),
  })
  .strict();

const RequestBody = z
  .object({
    concept: Concept,
    name: z.string().trim().min(2).max(80),
    phone: z.string().trim().min(8).max(20),
    sizeOrLength: z.string().trim().max(60).optional(),
    budget: z.string().trim().max(60).optional(),
    notes: z.string().trim().max(600).optional(),
  })
  .strict();

function sniff(buf: Buffer): string | null {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

// --------------------------------------------------------------------------- image helpers (sharp, loaded lazily)

async function sharpLib() {
  return (await import('sharp')).default;
}

/** Model output -> webp, longest side 1024 (small to send back and forth, plenty for a concept). */
export async function toConceptWebp(img: { mimeType: string; data: string }): Promise<string> {
  const sharp = await sharpLib();
  const out = await sharp(Buffer.from(img.data, 'base64')).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 88 }).toBuffer();
  return out.toString('base64');
}

const RATIOS: [string, number][] = [
  ['1:1', 1],
  ['3:4', 3 / 4],
  ['4:3', 4 / 3],
  ['2:3', 2 / 3],
  ['3:2', 3 / 2],
  ['4:5', 4 / 5],
  ['5:4', 5 / 4],
  ['9:16', 9 / 16],
  ['16:9', 16 / 9],
];

export async function imageMeta(buf: Buffer): Promise<{ width: number; height: number } | null> {
  try {
    const m = await (await sharpLib())(buf).metadata();
    return m.width && m.height ? { width: m.width, height: m.height } : null;
  } catch {
    return null;
  }
}

export function nearestRatio(width: number, height: number): string {
  const r = width / height;
  return RATIOS.reduce((best, cur) => (Math.abs(Math.log(cur[1] / r)) < Math.abs(Math.log(best[1] / r)) ? cur : best))[0];
}

/**
 * The image model only makes a few aspect ratios. To keep the customer's framing exactly, the photo is padded (mirrored
 * edges) to the nearest supported ratio before generation, and the result is cropped back to the original area and
 * size afterwards.
 */
export async function padToRatio(photo: Buffer): Promise<{ padded: Buffer; ratio: string; width: number; height: number; box: { left: number; top: number; width: number; height: number; outW: number; outH: number } } | null> {
  const meta = await imageMeta(photo);
  if (!meta) return null;
  const ratio = nearestRatio(meta.width, meta.height);
  const target = RATIOS.find((r) => r[0] === ratio)![1];
  const { width: w, height: h } = meta;
  const outW = target > w / h ? Math.round(h * target) : w;
  const outH = target > w / h ? h : Math.round(w / target);
  const left = Math.floor((outW - w) / 2);
  const top = Math.floor((outH - h) / 2);
  const sharp = await sharpLib();
  const padded = await sharp(photo)
    .extend({ left, right: outW - w - left, top, bottom: outH - h - top, extendWith: 'mirror' })
    .jpeg({ quality: 92 })
    .toBuffer();
  return { padded, ratio, width: w, height: h, box: { left, top, width: w, height: h, outW, outH } };
}

/** Crops a generated picture back to the customer's original area and size (see padToRatio). */
export async function cropBack(generated: Buffer, pad: NonNullable<Awaited<ReturnType<typeof padToRatio>>>): Promise<Buffer> {
  const sharp = await sharpLib();
  const m = await sharp(generated).metadata();
  const sx = (m.width ?? pad.box.outW) / pad.box.outW;
  const sy = (m.height ?? pad.box.outH) / pad.box.outH;
  const left = Math.max(0, Math.round(pad.box.left * sx));
  const top = Math.max(0, Math.round(pad.box.top * sy));
  const width = Math.min((m.width ?? 0) - left, Math.round(pad.box.width * sx));
  const height = Math.min((m.height ?? 0) - top, Math.round(pad.box.height * sy));
  return sharp(generated).extract({ left, top, width, height }).resize(pad.width, pad.height, { fit: 'fill' }).jpeg({ quality: 90 }).toBuffer();
}

/**
 * How much of the photo the try-on changed, 0..1 (mean absolute grey difference on a 64x64 grid after matching
 * sizes). A ring or earrings change a few percent; a re-drawn face or background changes far more.
 */
export async function photoChange(original: Buffer, edited: Buffer): Promise<number> {
  const sharp = await sharpLib();
  const grid = async (b: Buffer) => sharp(b).removeAlpha().greyscale().resize(64, 64, { fit: 'fill' }).raw().toBuffer();
  const [a, b] = await Promise.all([grid(original), grid(edited)]);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length / 255;
}
export const MAX_TRYON_CHANGE = Number(process.env.STYLIST_TRYON_MAX_CHANGE) > 0 ? Number(process.env.STYLIST_TRYON_MAX_CHANGE) : 0.085;

// --------------------------------------------------------------------------- routes

export interface DesignerContext {
  transport: GeminiTransport;
  usage: StylistUsageTracker;
  callChat: (body: GeminiRequest) => Promise<GeminiResult>;
  world: () => Promise<{ entries: CatalogueEntry[] }>;
  cards: (skus: string[], entries: readonly CatalogueEntry[]) => unknown[];
  productImageBytes: (entry: CatalogueEntry) => { mimeType: string; data: string } | null;
  clientKey: (req: Request) => string | undefined;
  noteQuota: (model: string, status: number) => void;
  stylistEnabled: () => boolean;
  store: DesignRequestStore;
  /** Folder for concept images of saved requests (private; never served as a directory). */
  privateDir?: string;
  /** Public site origin for links in WhatsApp/email, e.g. https://mangalroyalstudio.com */
  publicOrigin?: string;
  /** Test seam for the try-on faithfulness check. */
  measureChange?: (original: Buffer, edited: Buffer) => Promise<number>;
  /** Test seam: concept conversion (defaults to sharp -> webp). */
  toWebp?: (img: { mimeType: string; data: string }) => Promise<string>;
}

const handler = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next);
};

const RESTING = 'The AI designer is resting for now — please try again later, or browse the collection.';
const VISITOR_LIMIT = "You have reached today's limit of AI images. Please come back tomorrow, or tap Request this design to talk to our studio.";
const GEN_TROUBLE = 'The AI designer could not create that one. Please try again, or describe it a little differently.';
const BLOCKED = "I can't create that one. Try describing the jewellery a little differently.";

export function registerDesignerRoutes(app: Express, ctx: DesignerContext) {
  const enabled = () => ctx.stylistEnabled() && designerEnabled();
  const key = (req: Request) => ctx.clientKey(req);
  const designLimit = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: 8, keyPrefix: 'designer-design', clientKey: key });
  const inspireLimit = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: 4, keyPrefix: 'designer-inspire', clientKey: key });
  const tryonLimit = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: 5, keyPrefix: 'designer-tryon', clientKey: key });
  const requestLimit = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: 3, keyPrefix: 'designer-request', clientKey: key });
  const toWebp = ctx.toWebp ?? toConceptWebp;
  const measure = ctx.measureChange ?? photoChange;
  const privateDir = ctx.privateDir || process.env.DESIGN_PRIVATE_DIR || path.join(os.tmpdir(), 'mrs-design-requests');
  const origin = (ctx.publicOrigin || process.env.STOREFRONT_PUBLIC_URL || 'https://mangalroyalstudio.com').replace(/\/+$/, '');

  const guard = (res: Response): boolean => {
    if (enabled()) return true;
    res.status(404).json({ error: 'DESIGNER_DISABLED' });
    return false;
  };

  /** One image call, counted against the caps and the budget whether or not it produces a usable picture. */
  async function generate(visitor: string, flow: ImageFlow, parts: GeminiPart[], aspectRatio?: string): Promise<{ mimeType: string; data: string } | null> {
    const model = designerImageModel();
    try {
      const out = await ctx.transport(model, {
        contents: [{ role: 'user', parts }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { imageSize: '1K', ...(aspectRatio ? { aspectRatio } : {}) } },
      });
      await ctx.usage.recordImage(visitor, out.usage, flow);
      return out.images[0] ?? null;
    } catch (e) {
      // A refused or failed call may still be billed: count it (no token data, base price only).
      await ctx.usage.recordImage(visitor, undefined, flow);
      if (e instanceof GeminiError && e.kind === 'quota') ctx.noteQuota(model, e.status);
      throw e;
    }
  }

  const allowanceReply = (blocker: string | null) => (blocker === 'visitor_cap' ? VISITOR_LIMIT : RESTING);
  const failure = (e: unknown) => {
    if (e instanceof GeminiError) {
      console.warn(JSON.stringify({ event: 'DESIGNER_GEMINI_FAILURE', kind: e.kind, status: e.status }));
      if (e.kind === 'blocked') return BLOCKED;
      if (e.kind === 'quota') return RESTING;
    } else console.error('designer error', e instanceof Error ? e.message : 'unknown');
    return GEN_TROUBLE;
  };

  /** Reference photos (3-4 closest real pieces) for the house style. */
  function references(entries: readonly CatalogueEntry[], spec: DesignSpec) {
    const pieces = closestPieces(entries, spec, 4);
    const photos = pieces.map((p) => ctx.productImageBytes(p)).filter((x): x is { mimeType: string; data: string } => Boolean(x));
    return { pieces, photos };
  }

  async function makeConcepts(visitor: string, flow: ImageFlow, spec: DesignSpec, entries: readonly CatalogueEntry[], brandNote: boolean) {
    const allowance = await ctx.usage.imageAllowance(visitor);
    const { pieces, photos } = references(entries, spec);
    if (allowance.count === 0) return { concepts: [], pieces, blocker: allowance.blocker };
    const variants = ([1, 2] as const).slice(0, Math.min(2, allowance.count));
    const results = await Promise.allSettled(
      variants.map(async (v) => {
        const img = await generate(visitor, flow, [{ text: designPrompt(spec, v, photos.length, brandNote) }, ...photos.map((p) => ({ inlineData: p }))]);
        if (!img) return null;
        const data = await toWebp(img);
        return { id: randomUUID(), image: { mimeType: 'image/webp', data }, token: signConcept(data, spec), spec };
      })
    );
    const concepts = results.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []));
    const firstError = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    if (!concepts.length && firstError) throw firstError.reason;
    return { concepts, pieces, blocker: null };
  }

  const designResponse = (reply: string, concepts: unknown[], pieces: CatalogueEntry[], entries: readonly CatalogueEntry[], spec: DesignSpec | null) => ({
    reply,
    concepts,
    label: concepts.length ? CONCEPT_LABEL : undefined,
    products: ctx.cards(pieces.slice(0, 3).map((p) => p.sku), entries),
    estimate: spec && concepts.length ? roughEstimate(spec) : null,
  });

  /** The brief in plain English plus the options, read by the cheap chat model (Hinglish welcome). */
  async function readBrief(text: string): Promise<{ summary: string; isJewellery: boolean; opts: Partial<DesignSpec> }> {
    const fallback = { summary: text, isJewellery: true, opts: optionsFromText(text) };
    if (!text) return { summary: '', isJewellery: true, opts: {} };
    try {
      const out = await ctx.callChat({
        systemInstruction: {
          parts: [
            {
              text:
                'You turn a customer\'s jewellery idea (English or Hinglish) into a short design brief for a jewellery designer. Write "summary": one or two plain-English sentences describing only the jewellery piece (type, metal colour, stones, shapes, motifs, size and mood). Never name or describe another brand\'s design. Fill the option fields only when the customer clearly said so. "isJewellery" is false when the request is not for a piece of jewellery.',
            },
          ],
        },
        contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 400,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              summary: { type: 'STRING' },
              isJewellery: { type: 'BOOLEAN' },
              type: { type: 'STRING', enum: [...PIECE_TYPES] },
              metal: { type: 'STRING', enum: [...METALS] },
              stone: { type: 'STRING', enum: [...STONES] },
              shape: { type: 'STRING', enum: [...SHAPES] },
              style: { type: 'STRING', enum: [...STYLES] },
            },
            required: ['summary', 'isJewellery'],
          },
        },
      });
      const j = JSON.parse(out.text) as Record<string, unknown>;
      const fromText = optionsFromText(text);
      return {
        summary: typeof j.summary === 'string' && j.summary.trim() ? j.summary.trim().slice(0, 600) : text,
        isJewellery: j.isJewellery !== false,
        opts: {
          type: fromText.type ?? asType(j.type),
          metal: fromText.metal ?? asMetal(j.metal),
          stone: fromText.stone ?? asStone(j.stone),
          shape: fromText.shape ?? asShape(j.shape),
          style: fromText.style ?? asStyle(j.style),
        },
      };
    } catch {
      return fallback;
    }
  }

  const merge = (chips: z.infer<typeof Options> | undefined, opts: Partial<DesignSpec>, summary: string, source: DesignSpec['source']): DesignSpec => ({
    type: chips?.type ?? opts.type ?? null,
    metal: chips?.metal ?? opts.metal ?? null,
    stone: chips?.stone ?? opts.stone ?? null,
    shape: chips?.shape ?? opts.shape ?? null,
    style: chips?.style ?? opts.style ?? null,
    budgetInr: chips?.budgetInr ?? null,
    summary: summary.slice(0, 900),
    source,
    refinements: [],
  });

  app.get('/api/stylist/designer/status', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ enabled: enabled() });
  });

  // ------------------------------------------------------------------ A) design from a description (+ refinements)
  app.post(
    '/api/stylist/design',
    designLimit,
    handler(async (req, res) => {
      if (!guard(res)) return;
      const parsed = DesignBody.safeParse(req.body);
      if (!parsed.success || (!parsed.data.refine && !parsed.data.text && !parsed.data.options?.type)) {
        res.status(400).json({ error: 'VALIDATION_ERROR' });
        return;
      }
      const visitor = visitorKey(key(req));
      const { entries } = await ctx.world();
      const refine = parsed.data.refine;
      const said = refine ? refine.instruction : parsed.data.text ?? '';
      if (INAPPROPRIATE_RE.test(said)) {
        res.json({ reply: INAPPROPRIATE_REPLY, concepts: [], products: [], refused: 'inappropriate' });
        return;
      }
      if (isBrandCopyRequest(said)) {
        res.json({ reply: BRAND_COPY_REPLY, concepts: [], products: [], refused: 'brand_copy' });
        return;
      }
      try {
        if (refine) {
          const c = refine.concept;
          if (!verifyConcept(c.image.data, c.spec, c.token)) {
            res.status(400).json({ error: 'INVALID_CONCEPT', message: 'That design has expired. Please create it again.' });
            return;
          }
          const allowance = await ctx.usage.imageAllowance(visitor);
          if (allowance.count === 0) {
            res.json({ reply: allowanceReply(allowance.blocker), concepts: [], products: [], resting: true });
            return;
          }
          const spec: DesignSpec = {
            ...c.spec,
            metal: metalAfterRefinement(c.spec.metal, refine.instruction),
            source: 'refined',
            refinements: [...c.spec.refinements, refine.instruction].slice(-8),
          };
          const img = await generate(visitor, 'designer', [{ inlineData: c.image }, { text: refinePrompt(c.spec, refine.instruction) }]);
          if (!img) {
            res.json({ reply: GEN_TROUBLE, concepts: [], products: [] });
            return;
          }
          const data = await toWebp(img);
          const concept = { id: randomUUID(), image: { mimeType: 'image/webp', data }, token: signConcept(data, spec), spec };
          res.json(designResponse(`Here is your design with that change: ${refine.instruction}.`, [concept], closestPieces(entries, spec, 3), entries, spec));
          return;
        }
        const text = parsed.data.text ?? '';
        const brand = mentionedBrand(text);
        const brief = await readBrief(text.replace(new RegExp(brand ?? '\\b\\B', 'ig'), '').trim() || text);
        if (!brief.isJewellery) {
          res.json({ reply: 'I can design jewellery pieces: rings, earrings, pendants, necklaces, bracelets, bangles and nose pins. What would you like?', concepts: [], products: [] });
          return;
        }
        const spec = merge(parsed.data.options, brief.opts, brief.summary || specWords(merge(parsed.data.options, {}, '', 'designer')).join('. '), 'designer');
        const out = await makeConcepts(visitor, 'designer', spec, entries, brand !== null);
        if (!out.concepts.length) {
          res.json({ ...designResponse(allowanceReply(out.blocker), [], out.pieces, entries, null), resting: true });
          return;
        }
        const intro = `${brand ? BRAND_SIMILAR_NOTE + ' ' : ''}Here ${out.concepts.length === 2 ? 'are two concepts' : 'is a concept'} for: ${spec.summary}`;
        res.json(designResponse(intro, out.concepts, out.pieces, entries, spec));
      } catch (e) {
        res.json({ reply: failure(e), concepts: [], products: [] });
      }
    })
  );

  // ------------------------------------------------------------------ B) inspiration photo -> ORIGINAL design
  app.post(
    '/api/stylist/inspire',
    inspireLimit,
    handler(async (req, res) => {
      if (!guard(res)) return;
      const parsed = InspireBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR' });
        return;
      }
      const raw = Buffer.from(parsed.data.image.data, 'base64');
      if (sniff(raw) !== parsed.data.image.mimeType || raw.length > 1_500_000) {
        res.status(400).json({ error: 'INVALID_IMAGE', message: 'Please upload a JPEG, PNG or WebP photo (the app shrinks it for you).' });
        return;
      }
      const said = parsed.data.text ?? '';
      if (INAPPROPRIATE_RE.test(said)) {
        res.json({ reply: INAPPROPRIATE_REPLY, concepts: [], products: [], refused: 'inappropriate' });
        return;
      }
      if (isBrandCopyRequest(said)) {
        res.json({ reply: BRAND_COPY_REPLY, concepts: [], products: [], refused: 'brand_copy' });
        return;
      }
      const visitor = visitorKey(key(req));
      try {
        const { entries } = await ctx.world();
        // The photo goes to the chat model ONLY, which describes the STYLE in words. The image model never sees it,
        // so the new design cannot be a copy of the photo.
        const out = await ctx.callChat({
          systemInstruction: {
            parts: [
              {
                text:
                  'You look at a photo of a jewellery piece a customer likes, for a designer who will create a NEW, ORIGINAL piece in a similar mood (never a copy). "style": one sentence on the general mood only: piece type, metal colour, colour palette, level of detail (minimal or ornate), design era. "signature": the most distinctive elements of THIS piece (its exact motif, silhouette, arrangement) that the new design must NOT reproduce as they are. Do not describe logos, monograms, brand signature motifs or text, and never name a brand. "brandMarks" is true if you see any logo, monogram, brand name or a famous brand\'s signature motif. "isJewellery" is false if the photo does not show jewellery. "personMinor" is true if the photo shows a person who may be under 18.',
              },
            ],
          },
          contents: [{ role: 'user', parts: [{ inlineData: parsed.data.image }, { text: 'Describe the style of this piece.' }] }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 500,
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                isJewellery: { type: 'BOOLEAN' },
                personMinor: { type: 'BOOLEAN' },
                brandMarks: { type: 'BOOLEAN' },
                style: { type: 'STRING' },
                signature: { type: 'STRING' },
                type: { type: 'STRING', enum: [...PIECE_TYPES] },
                metal: { type: 'STRING', enum: [...METALS] },
                stone: { type: 'STRING', enum: [...STONES] },
                shape: { type: 'STRING', enum: [...SHAPES] },
              },
              required: ['isJewellery', 'brandMarks', 'style'],
            },
          },
        });
        const j = JSON.parse(out.text) as Record<string, unknown>;
        if (j.isJewellery === false) {
          res.json({ reply: 'Please upload a clear photo of a jewellery piece you like, and I will create an original design in a similar style.', concepts: [], products: [] });
          return;
        }
        const style = String(j.style ?? '').replace(/\s+/g, ' ').slice(0, 500);
        const signature = String(j.signature ?? '').replace(/\s+/g, ' ').slice(0, 300);
        const summary = `An original piece in a similar mood to: ${style}${said ? ` The customer's wishes come first: ${said}.` : ''}${signature ? ` Do NOT reproduce these distinctive elements of the inspiration as they are: ${signature}. Reinterpret them with a different motif, silhouette and arrangement.` : ''} Change the design meaningfully so it is clearly a new design, not a copy.`;
        const wished = optionsFromText(said);
        const spec = merge(
          parsed.data.options,
          { type: wished.type ?? asType(j.type), metal: wished.metal ?? asMetal(j.metal), stone: wished.stone ?? asStone(j.stone), shape: wished.shape ?? asShape(j.shape), style: wished.style ?? null },
          summary,
          'inspiration'
        );
        const brandish = j.brandMarks === true || mentionedBrand(said) !== null;
        const made = await makeConcepts(visitor, 'inspiration', spec, entries, brandish);
        if (!made.concepts.length) {
          res.json({ ...designResponse(allowanceReply(made.blocker), [], made.pieces, entries, null), resting: true });
          return;
        }
        const intro = `${brandish ? BRAND_SIMILAR_NOTE + ' ' : ''}I see: ${style} Here ${made.concepts.length === 2 ? 'are two original designs' : 'is an original design'} in that spirit.`;
        res.json({ ...designResponse(intro, made.concepts, made.pieces, entries, spec), styleRead: style });
      } catch (e) {
        res.json({ reply: failure(e), concepts: [], products: [] });
      }
    })
  );

  // ------------------------------------------------------------------ C) try it on me
  app.post(
    '/api/stylist/tryon',
    tryonLimit,
    handler(async (req, res) => {
      if (!guard(res)) return;
      if (req.body?.consent !== true) {
        res.status(400).json({ error: 'CONSENT_REQUIRED', message: 'Please tick the consent box before uploading your photo.' });
        return;
      }
      const parsed = TryOnBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR' });
        return;
      }
      let photo: Buffer | null = Buffer.from(parsed.data.photo.data, 'base64');
      if (sniff(photo) !== parsed.data.photo.mimeType || photo.length > 1_500_000) {
        res.status(400).json({ error: 'INVALID_IMAGE', message: 'Please upload a JPEG, PNG or WebP photo (the app shrinks it for you).' });
        return;
      }
      if (parsed.data.note && INAPPROPRIATE_RE.test(parsed.data.note)) {
        res.json({ reply: INAPPROPRIATE_REPLY, refused: 'inappropriate' });
        return;
      }
      const visitor = visitorKey(key(req));
      try {
        const { entries } = await ctx.world();
        // The jewellery: a catalogue piece (its real product photo) or a signed concept.
        let jewel: { mimeType: string; data: string } | null = null;
        let wear = '';
        let type: DesignSpec['type'] = null;
        let products: unknown[] = [];
        if ('sku' in parsed.data.piece) {
          const sku = parsed.data.piece.sku.toUpperCase();
          const entry = entries.find((e) => e.sku.toUpperCase() === sku);
          jewel = entry ? ctx.productImageBytes(entry) : null;
          if (!entry || !jewel) {
            res.status(404).json({ error: 'PIECE_NOT_FOUND', message: 'That piece is not available for try-on.' });
            return;
          }
          wear = wearInstruction(entry);
          type = typeOfCatalogueEntry(entry);
          products = ctx.cards([entry.sku], entries);
        } else {
          const c = parsed.data.piece.concept;
          if (!verifyConcept(c.image.data, c.spec, c.token)) {
            res.status(400).json({ error: 'INVALID_CONCEPT', message: 'That design has expired. Please create it again.' });
            return;
          }
          jewel = c.image;
          type = c.spec.type;
          wear = wearForType(type);
        }
        if (parsed.data.note) wear += ` (customer note: ${parsed.data.note})`;

        // Safety read of the photo (chat model). Without it, no try-on.
        const photoPart: GeminiPart = { inlineData: parsed.data.photo };
        let safety: Record<string, unknown>;
        try {
          const s = await ctx.callChat({
            systemInstruction: {
              parts: [
                {
                  text:
                    'You check a photo before a jewellery try-on preview. Answer only with the JSON fields. "personVisible": a real person is clearly visible. "possiblyUnder18": the person could be a child or teenager (be cautious: true when unsure). "nudityOrSexual": any nudity, underwear/swimwear focus or sexual content. "earVisible", "neckVisible", "handVisible", "faceVisible": that body part is clearly visible.',
                },
              ],
            },
            contents: [{ role: 'user', parts: [photoPart, { text: 'Check this photo.' }] }],
            generationConfig: {
              temperature: 0,
              maxOutputTokens: 200,
              responseMimeType: 'application/json',
              responseSchema: {
                type: 'OBJECT',
                properties: {
                  personVisible: { type: 'BOOLEAN' },
                  possiblyUnder18: { type: 'BOOLEAN' },
                  nudityOrSexual: { type: 'BOOLEAN' },
                  earVisible: { type: 'BOOLEAN' },
                  neckVisible: { type: 'BOOLEAN' },
                  handVisible: { type: 'BOOLEAN' },
                  faceVisible: { type: 'BOOLEAN' },
                },
                required: ['personVisible', 'possiblyUnder18', 'nudityOrSexual'],
              },
            },
          });
          safety = JSON.parse(s.text) as Record<string, unknown>;
        } catch (e) {
          if (e instanceof GeminiError && e.kind === 'blocked') {
            res.json({ reply: INAPPROPRIATE_REPLY, refused: 'inappropriate' });
            return;
          }
          res.json({ reply: 'The try-on is resting right now — please try again in a bit.', resting: true });
          return;
        }
        if (safety.possiblyUnder18 === true) {
          res.json({ reply: CHILD_REPLY, refused: 'minor' });
          return;
        }
        if (safety.nudityOrSexual === true) {
          res.json({ reply: INAPPROPRIATE_REPLY, refused: 'inappropriate' });
          return;
        }
        if (safety.personVisible !== true) {
          res.json({ reply: NOT_PERSON_REPLY, refused: 'no_person' });
          return;
        }
        const part = neededPart(type);
        const visible = { ear: safety.earVisible, neck: safety.neckVisible, hand: safety.handVisible, face: safety.faceVisible };
        if (part && visible[part] === false) {
          const where = { ear: 'an ear', neck: 'your neck', hand: 'a hand', face: 'your face' }[part];
          res.json({ reply: `For this piece I need a photo with ${where} clearly visible. Please try another photo.`, refused: 'part_not_visible' });
          return;
        }
        const allowance = await ctx.usage.imageAllowance(visitor);
        if (allowance.count === 0) {
          res.json({ reply: allowanceReply(allowance.blocker), resting: true });
          return;
        }
        const pad = await padToRatio(photo).catch(() => null);
        const sendPart: GeminiPart = pad ? { inlineData: { mimeType: 'image/jpeg', data: pad.padded.toString('base64') } } : photoPart;
        let result: { mimeType: string; data: string } | null = null;
        let change = 1;
        const img = await generate(visitor, 'tryon', [sendPart, { inlineData: jewel }, { text: tryOnPrompt(wear) }], pad?.ratio);
        if (img) {
          const raw = Buffer.from(img.data, 'base64');
          const back = pad ? await cropBack(raw, pad).catch(() => null) : null;
          const edited = back ?? raw;
          change = await measure(photo, edited);
          if (change <= MAX_TRYON_CHANGE) result = { mimeType: back ? 'image/jpeg' : img.mimeType, data: edited.toString('base64') };
        }
        photo = null; // drop our reference to the customer's photo as soon as we are done with it
        if (!result) {
          console.warn(JSON.stringify({ event: 'DESIGNER_TRYON_REJECTED', reason: img ? 'changed_too_much' : 'no_image', change: Math.round(change * 1000) / 1000 }));
          res.json({ reply: 'I could not make a faithful preview from that photo (it changed more than just adding the jewellery). Please try a clearer, well-lit photo.', products });
          return;
        }
        res.json({ reply: 'Here is your try-on preview.', image: result, label: TRYON_LABEL, products });
      } catch (e) {
        res.json({ reply: failure(e) });
      }
    })
  );

  // ------------------------------------------------------------------ D) custom order enquiry
  app.post(
    '/api/stylist/design-request',
    requestLimit,
    handler(async (req, res) => {
      if (!guard(res)) return;
      const parsed = RequestBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Please fill in your name and phone number.' });
        return;
      }
      const d = parsed.data;
      if (!verifyConcept(d.concept.image.data, d.concept.spec, d.concept.token)) {
        res.status(400).json({ error: 'INVALID_CONCEPT', message: 'That design has expired. Please create it again.' });
        return;
      }
      const phone = normalisePhone(d.phone);
      if (!phone) {
        res.status(400).json({ error: 'INVALID_PHONE', message: 'Please enter a 10-digit Indian mobile number.' });
        return;
      }
      const id = randomUUID();
      const imageToken = randomBytes(16).toString('hex');
      const reference = `MRS-D-${randomBytes(4).toString('hex').toUpperCase()}`;
      const imageFile = `${id}.webp`;
      fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(privateDir, imageFile), Buffer.from(d.concept.image.data, 'base64'), { mode: 0o600 });
      const spec = d.concept.spec;
      const estimate = roughEstimate(spec);
      const description = [spec.summary, ...spec.refinements.map((r) => `Refinement: ${r}`)].join('\n');
      const rec = await ctx.store.create({
        id,
        reference,
        imageToken,
        imageFile,
        name: d.name,
        phone,
        sizeOrLength: d.sizeOrLength || null,
        budgetText: d.budget || null,
        notes: d.notes || null,
        pieceType: spec.type,
        source: spec.source,
        description,
        options: { type: spec.type, metal: spec.metal, stone: spec.stone, shape: spec.shape, style: spec.style, budgetInr: spec.budgetInr, refinements: spec.refinements, words: specWords(spec) },
        estimate,
      });
      const imageUrl = `${origin}/api/v1/public/design-concepts/${imageToken}.webp`;
      const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
      const lines = [
        `Hi Mangal Royal Studio, I'd like this design made (ref ${reference}).`,
        `Design: ${spec.summary}`,
        ...specWords(spec),
        ...(spec.refinements.length ? [`Changes: ${spec.refinements.join('; ')}`] : []),
        ...(d.sizeOrLength ? [`Size/length: ${d.sizeOrLength}`] : []),
        ...(d.budget ? [`Budget: ${d.budget}`] : []),
        ...(d.notes ? [`Notes: ${d.notes}`] : []),
        `Name: ${d.name}`,
        `Image: ${imageUrl}`,
      ];
      const whatsappUrl = `https://wa.me/919867898400?text=${encodeURIComponent(lines.join('\n'))}`;
      const to = storeNotifyAddress();
      if (to) {
        const mail = renderEmail({
          heading: `New custom design request ${reference}`,
          paragraphs: [
            `${d.name} · ${phone}`,
            description,
            specWords(spec).join('\n'),
            [d.sizeOrLength && `Size/length: ${d.sizeOrLength}`, d.budget && `Budget: ${d.budget}`, d.notes && `Notes: ${d.notes}`].filter(Boolean).join('\n') || 'No size, budget or notes given.',
            estimate ? `Rough estimate shown to the customer: ${inr(estimate.lowInr)} – ${inr(estimate.highInr)} (${estimate.label}).` : 'No estimate was shown (piece type or stones not on the rate card).',
            `Concept image: ${imageUrl}`,
          ],
          action: { label: 'Open in admin', url: `${origin}/admin` },
        });
        sendEmail({ to, subject: `Custom design request ${reference} — ${d.name.replace(/[\r\n]+/g, " ").slice(0, 40)}`, html: mail.html, text: mail.text }).catch(() =>
          console.warn(JSON.stringify({ event: 'DESIGN_REQUEST_EMAIL_FAILED', reference }))
        );
      }
      res.status(201).json({ reference: rec.reference, whatsappUrl, estimate });
    })
  );

  app.get(
    '/api/public/design-concepts/:file',
    handler(async (req, res) => {
      const m = /^([0-9a-f]{32})\.webp$/.exec(String(req.params.file ?? ''));
      const rec = m ? await ctx.store.byToken(m[1]!) : null;
      const file = rec ? path.join(privateDir, path.basename(rec.imageFile)) : '';
      if (!rec || !fs.existsSync(file)) {
        res.status(404).json({ error: 'NOT_FOUND' });
        return;
      }
      res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=86400', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' });
      res.send(fs.readFileSync(file));
    })
  );

  return {
    store: ctx.store,
    readImage: async (id: string): Promise<Buffer | null> => {
      const rec = await ctx.store.get(id);
      const file = rec ? path.join(privateDir, path.basename(rec.imageFile)) : '';
      return rec && fs.existsSync(file) ? fs.readFileSync(file) : null;
    },
  };
}

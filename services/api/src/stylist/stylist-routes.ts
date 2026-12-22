/**
 * AI Stylist routes (public paths /api/v1/stylist/*, mapped to /api/stylist/* by app.ts).
 *
 *   GET  /api/stylist/status   -> { enabled }                       storefront shows the button only when true
 *   POST /api/stylist/chat     -> { reply, products[], resting? }   grounded chat (see stylist-core.ts)
 *   POST /api/stylist/outfit   -> { reply, products[], image?, aiGenerated, label, resting? }
 *
 * Off unless STYLIST_ENABLED=true AND GEMINI_API_KEY is set. Conversations and uploaded photos are never stored
 * (only a hash of the photo and the generated preview are kept in memory for 24 h so a repeat request is free).
 * Quota (429) and any other Gemini failure return HTTP 200 with a calm message; quota failures are logged
 * (console JSON line + a throttled AuditLog row STYLIST_QUOTA_EXHAUSTED) so we know when to move to the paid tier.
 */
import { checkPreviewImage as defaultCheckPreview, type PreviewCheck } from './preview-check.js';
import { RecentPicks } from './recent-picks.js';
import { MemoryDesignRequestStore, designerEnabled, registerDesignerRoutes, type DesignRequestStore } from './designer-routes.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { JewelleryProductSpec } from '@mrs/shared';
import { createRateLimiter } from '../middleware/auth.js';
import {
  GeminiError,
  chatModel,
  chatModels,
  geminiConfigured,
  httpGemini,
  imageModel,
  type GeminiContent,
  type GeminiPart,
  type GeminiRequest,
  type GeminiTransport,
} from './gemini-client.js';
import { StylistUsageTracker, visitorKey, type StylistSettingsStore } from './usage-tracker.js';
import {
  COMPARE_RE,
  DISCOUNT_REPLY,
  DISCOUNT_RE,
  FALLBACK_REPLY,
  INJECTION_REPLY,
  INJECTION_RE,
  OUTFIT_PROMPT_ADDENDUM,
  QUICK_ESTIMATE_RE,
  RESTING_REPLY,
  RING_SIZE_REPLY,
  RING_SIZE_RE,
  SYSTEM_PROMPT,
  UngroundedReply,
  compareReply,
  formatInr,
  parseIntent,
  buildCatalogue,
  buildPromptContext,
  buyable,
  groundReply,
  quickEstimateReply,
  selectCandidates,
  wearInstruction,
  selectOutfitCandidates,
  sanitizeOutfitRead,
  DEFAULT_OUTFIT_READ,
  OUTFIT_COLOURS,
  OUTFIT_STYLES,
  type OutfitRead,
  type CatalogueEntry,
  type PolicyFacts,
} from './stylist-core.js';

export const OUTFIT_LABEL = 'AI style preview on a model — the actual piece may differ slightly. See product photos for exact design.';
export const PREVIEW_UNAVAILABLE_LINE = 'Preview not available right now — here are your matches';
export const PREVIEW_RESTING_NOTE = ' (The style preview is resting for now, but the suggestions above still stand.)';
export const PREVIEW_VISITOR_LIMIT_NOTE = ' (You have reached today\'s limit of style previews. Please try again tomorrow; the suggestions above still stand.)';

const GENERIC_TROUBLE = 'Our AI Stylist is having trouble right now — please try again in a moment, or browse the collection.';

const ChatBody = z
  .object({
    messages: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(600) }).strict())
      .min(1)
      .max(12),
    /** Pieces the customer is looking at (current product page or the cards just shown): used by 'Quick estimate'. */
    focus: z.object({ handles: z.array(z.string().trim().max(160)).max(6) }).strict().optional(),
  })
  .strict();

const OutfitBody = z
  .object({
    image: z.object({ mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']), data: z.string().min(100).max(5_600_000) }).strict(),
    sku: z.string().trim().max(40).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/** The storefront shrinks photos to 768 px before upload; anything clearly larger is refused (null = size unknown, allowed). */
const MAX_IMAGE_SIDE = 800;

export function imageSide(buf: Buffer, mime: string): number | null {
  try {
    if (mime === 'image/png' && buf.length > 24 && buf.subarray(12, 16).toString() === 'IHDR') return Math.max(buf.readUInt32BE(16), buf.readUInt32BE(20));
    if (mime === 'image/jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buf[i + 1]!;
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return Math.max(buf.readUInt16BE(i + 5), buf.readUInt16BE(i + 7));
        i += 2 + buf.readUInt16BE(i + 2);
      }
      return null;
    }
    if (mime === 'image/webp' && buf.length > 30) {
      const kind = buf.subarray(12, 16).toString();
      if (kind === 'VP8X') return Math.max(1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3));
      if (kind === 'VP8 ') return Math.max(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
      if (kind === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return Math.max((b & 0x3fff) + 1, ((b >> 14) & 0x3fff) + 1);
      }
    }
  } catch {
    /* unknown */
  }
  return null;
}

function sniffImage(buf: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

export interface StylistDeps {
  /** Same pipeline as the public catalogue (authoritative price, stock hold), already public-shaped. */
  loadPublicProducts: () => Promise<JewelleryProductSpec[]>;
  getPolicyFacts: () => Promise<PolicyFacts>;
  addAuditLog: (entry: {
    actorEmail: string;
    actorRole: 'SYSTEM';
    action: string;
    entityType: string;
    entityId: string;
    summary: string;
  }) => Promise<unknown>;
  productAssetsBaseDir: string;
  /** Test seam; defaults to the real Gemini REST transport. */
  transport?: GeminiTransport;
  /** Persistent key/value store (StoreSetting) for usage counters and the monthly budget guard. In-memory when absent. */
  settings?: StylistSettingsStore;
  /** Test seam; defaults to the flat-patch check on the generated picture. */
  checkPreview?: (image: { mimeType: string; data: string }) => Promise<PreviewCheck>;
  /** Saved "Request this design" enquiries (Postgres in production; in memory when absent). */
  designStore?: DesignRequestStore;
  /** Private folder for concept images of saved requests (DESIGN_PRIVATE_DIR when absent). */
  designPrivateDir?: string;
  /** Test seams for the designer (see designer-routes.ts). */
  designerSeams?: { measureChange?: (a: Buffer, b: Buffer) => Promise<number>; toWebp?: (img: { mimeType: string; data: string }) => Promise<string> };
}

const handler = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next);
};

export function registerStylistRoutes(
  app: Express,
  deps: StylistDeps
): { quotaFailures: () => number; usage: StylistUsageTracker; designer: ReturnType<typeof registerDesignerRoutes> } {
  const transport = deps.transport ?? httpGemini;
  const enabled = () => process.env.STYLIST_ENABLED === 'true' && (deps.transport !== undefined || geminiConfigured());
  // Behind our nginx every request arrives from the proxy, so req.ip is the SAME for all visitors and one shared
  // bucket made the stylist 'rest' for everyone. nginx overwrites X-Real-IP with the real client address and the API
  // port is bound to loopback, so only nginx can set it. Used for the stylist only; other limiters are unchanged.
  const clientKey = (req: Request): string | undefined => {
    const v = req.headers['x-real-ip'];
    const ip = (Array.isArray(v) ? v[0] : v)?.trim();
    return ip && ip.length <= 64 && /^[0-9a-fA-F:.]+$/.test(ip) ? ip : undefined;
  };
  const chatLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 20, keyPrefix: 'stylist-chat', clientKey });
  const outfitLimit = createRateLimiter({ windowMs: 5 * 60_000, maxRequests: 4, keyPrefix: 'stylist-outfit', clientKey });

  // Site-wide and per-visitor caps, daily counters and the monthly budget guard (see usage-tracker.ts).
  const usage = new StylistUsageTracker(deps.settings);
  const recent = new RecentPicks(deps.settings);
  const checkPreview = deps.checkPreview ?? defaultCheckPreview;
  // Same photo + same piece asked again: serve the earlier result instead of paying for another image (24 h, 40 entries).
  const outfitCache = new Map<string, { at: number; body: Record<string, unknown> }>();
  const CACHE_MS = 24 * 60 * 60_000;
  const cacheGet = (k: string) => {
    const hit = outfitCache.get(k);
    if (!hit) return null;
    if (Date.now() - hit.at > CACHE_MS) {
      outfitCache.delete(k);
      return null;
    }
    return hit.body;
  };
  const cacheSet = (k: string, body: Record<string, unknown>) => {
    outfitCache.set(k, { at: Date.now(), body });
    while (outfitCache.size > 40) outfitCache.delete(outfitCache.keys().next().value as string);
  };

  let quotaCount = 0;
  let lastQuotaAudit = 0;
  const noteQuota = (model: string, status: number) => {
    quotaCount += 1;
    console.warn(JSON.stringify({ event: 'STYLIST_QUOTA_EXHAUSTED', model, status, at: new Date().toISOString(), count: quotaCount }));
    if (Date.now() - lastQuotaAudit > 60 * 60_000) {
      lastQuotaAudit = Date.now();
      deps
        .addAuditLog({
          actorEmail: 'ops@mangalroyalstudio.com',
          actorRole: 'SYSTEM',
          action: 'STYLIST_QUOTA_EXHAUSTED',
          entityType: 'AiStylist',
          entityId: model,
          summary: `Gemini quota reached for ${model} (HTTP ${status}); customers were shown the "resting" message. ${quotaCount} such failure(s) since the API process started. Consider the paid tier if this repeats.`,
        })
        .catch(() => undefined);
    }
  };

  // Catalogue cache (60 s): the stylist never needs fresher data than the product pages' own revalidation.
  let cache: { at: number; entries: CatalogueEntry[]; facts: PolicyFacts } | null = null;
  const world = async () => {
    if (cache && Date.now() - cache.at < 60_000) return cache;
    const [products, facts] = await Promise.all([deps.loadPublicProducts(), deps.getPolicyFacts()]);
    cache = { at: Date.now(), entries: buildCatalogue(products), facts };
    return cache;
  };

  const cards = (skus: string[], entries: readonly CatalogueEntry[]) =>
    skus
      .map((s) => entries.find((e) => e.sku === s))
      .filter((e): e is CatalogueEntry => Boolean(e))
      .map((e) => ({
        sku: e.sku,
        handle: e.handle,
        title: e.title,
        category: e.category,
        priceInr: e.priceInr,
        availability: e.availability,
        imageUrl: e.imageUrl,
      }));

  const failureReply = (e: unknown, model: string) => {
    if (e instanceof GeminiError) {
      if (e.kind === 'quota') {
        if (model === imageModel()) noteQuota(model, e.status);
        return RESTING_REPLY;
      }
      console.warn(JSON.stringify({ event: 'STYLIST_GEMINI_FAILURE', kind: e.kind, status: e.status, model }));
      return e.kind === 'blocked' ? "I can't help with that one. Tell me the occasion or your budget and I'll suggest pieces." : GENERIC_TROUBLE;
    }
    console.error('stylist error', e instanceof Error ? e.message : 'unknown');
    return GENERIC_TROUBLE;
  };

  /** Chat call with model fallback: the next model is tried on 503 / 404 / 429; the most useful error is rethrown. */
  async function callChat(body: GeminiRequest) {
    let lastError: unknown;
    for (const model of chatModels()) {
      try {
        const out = await transport(model, body);
        await usage.recordChatTokens(out.usage);
        return out;
      } catch (e) {
        lastError = e;
        const retryable = e instanceof GeminiError && (e.kind === 'unavailable' || e.kind === 'quota' || (e.kind === 'bad_request' && e.status === 404));
        if (!retryable) throw e;
        if (e instanceof GeminiError && e.kind === 'quota') noteQuota(model, e.status);
      }
    }
    throw lastError;
  }

  /** One grounded model turn. Retries once if the reply broke a rule; falls back to a safe sentence. */
  async function groundedTurn(
    contents: GeminiContent[],
    ctx: ReturnType<typeof buildPromptContext>,
    candidates: CatalogueEntry[],
    extraSystem = ''
  ): Promise<{ text: string; skus: string[] }> {
    let note = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await callChat({
        systemInstruction: { parts: [{ text: `${SYSTEM_PROMPT}${extraSystem}\n\n${ctx.text}${note}` }] },
        contents,
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 800,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: { reply: { type: 'STRING' }, picks: { type: 'ARRAY', items: { type: 'STRING' } } },
            required: ['reply', 'picks'],
          },
        },
      });
      try {
        const parsed = JSON.parse(out.text) as { reply?: unknown; picks?: unknown };
        if (typeof parsed.reply !== 'string') throw new UngroundedReply('no reply');
        return groundReply(parsed.reply, Array.isArray(parsed.picks) ? parsed.picks.map(String) : [], candidates, ctx.allowedNumbers);
      } catch (e) {
        const reason = e instanceof UngroundedReply ? e.reason : 'unparseable output';
        console.warn(JSON.stringify({ event: 'STYLIST_UNGROUNDED', reason, attempt }));
        note = `\n\nYour previous answer was rejected (${reason}). Answer again following every HARD RULE: tokens for pieces, and only numbers from STUDIO FACTS or CATALOGUE.`;
      }
    }
    return { text: FALLBACK_REPLY, skus: [] };
  }

  app.get('/api/stylist/status', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ enabled: enabled(), designer: enabled() && designerEnabled() });
  });

  app.post(
    '/api/stylist/chat',
    chatLimit,
    handler(async (req, res) => {
      if (!enabled()) {
        res.status(404).json({ error: 'STYLIST_DISABLED' });
        return;
      }
      const parsed = ChatBody.safeParse(req.body);
      if (!parsed.success || parsed.data.messages[parsed.data.messages.length - 1]!.role !== 'user') {
        res.status(400).json({ error: 'VALIDATION_ERROR' });
        return;
      }
      const msgs = parsed.data.messages;
      const lastText = msgs[msgs.length - 1]!.text;
      // Answers that need no model: refusals, ring sizes. They cost nothing and cannot be talked round.
      if (INJECTION_RE.test(lastText)) {
        res.json({ reply: INJECTION_REPLY, products: [] });
        return;
      }
      if (DISCOUNT_RE.test(lastText)) {
        res.json({ reply: DISCOUNT_REPLY, products: [], expert: true });
        return;
      }
      if (RING_SIZE_RE.test(lastText)) {
        res.json({ reply: RING_SIZE_REPLY, products: [], expert: true });
        return;
      }
      if (!(await usage.takeChat())) {
        res.json({ reply: RESTING_REPLY, products: [], resting: true });
        return;
      }
      try {
        const { entries, facts } = await world();
        const wanted = new Set((parsed.data.focus?.handles ?? []).map((h) => h.toLowerCase()));
        const shown = entries.filter((e) => wanted.has(e.handle.toLowerCase()));
        if (QUICK_ESTIMATE_RE.test(lastText)) {
          // Deterministic, no model call: net weight x gold rate + diamond ct x diamond rate, labelled approximate.
          const q = quickEstimateReply(shown);
          res.json({ reply: q.text, products: cards(q.skus, entries), quickEstimate: q.skus.length > 0 });
          return;
        }
        if (COMPARE_RE.test(lastText)) {
          const c = compareReply(shown);
          res.json({ reply: c.text, products: cards(c.skus, entries), compare: c.rows.length ? c.rows : undefined });
          return;
        }
        // Conversation memory: the earlier turns of this session are sent with every message, so "cheaper" or
        // "in rose gold" refines what was just shown instead of starting again.
        const userText = msgs.filter((m) => m.role === 'user').slice(-4).map((m) => m.text).join(' ');
        const shownPrices = shown.map((e) => e.priceInr).filter((p): p is number => p !== null);
        const intent = parseIntent(userText, shownPrices.length ? Math.min(...shownPrices) : null);
        const candidates = selectCandidates(entries, userText, 12, intent);
        const notes: string[] = [];
        if (intent.budgetInr !== null) notes.push(`Budget: at most ${formatInr(intent.budgetInr)}. Recommend only pieces priced at or below it. Write amounts in full rupees, never as 50k.`);
        if (intent.occasion) notes.push(`Occasion: ${intent.occasion}.`);
        if (intent.colour) notes.push(`Metal colour asked for: ${intent.colour} gold. Only pieces whose details say so may be described that way; if none do, say that honestly.`);
        if (intent.cheaper) notes.push('The customer wants cheaper options than the pieces already shown.');
        const ctx = buildPromptContext(facts, candidates, notes);
        const contents: GeminiContent[] = msgs.slice(-8).map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] }));
        const out = await groundedTurn(contents, ctx, candidates);
        await recent.record(out.skus);
        res.json({
          reply: out.text,
          products: cards(out.skus, entries),
          intent: { budgetInr: intent.budgetInr, occasion: intent.occasion },
        });
      } catch (e) {
        res.json({ reply: failureReply(e, chatModel()), products: [], resting: true });
      }
    })
  );

  /** Product photo for the image model: the 800px .webp beside the png when present. */
  function productImageBytes(entry: CatalogueEntry): { mimeType: string; data: string } | null {
    const m = /^\/api\/public\/product-images\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)$/.exec(entry.imageUrl);
    if (!m) return null;
    const dir = path.join(deps.productAssetsBaseDir, m[1]!, m[2]!);
    const base = path.basename(m[3]!, path.extname(m[3]!));
    for (const [ext, mime] of [['.webp', 'image/webp'], ['.png', 'image/png'], ['.jpg', 'image/jpeg']] as const) {
      const file = path.join(dir, base + ext);
      if (path.dirname(file) !== dir) continue;
      if (fs.existsSync(file)) return { mimeType: mime, data: fs.readFileSync(file).toString('base64') };
    }
    return null;
  }

  /** Cheap classification of the photo (style + main colours) so pieces can be chosen by fit before the main reply. */
  async function readOutfit(imagePart: GeminiPart): Promise<OutfitRead> {
    try {
      const out = await callChat({
        systemInstruction: {
          parts: [
            {
              text:
                'You look at one photo of an outfit for a jewellery stylist. Classify the outfit style: "ethnic" (saree, lehenga, Anarkali, salwar kameez, heavy traditional wear), "western" (dresses, gowns, blazers, tops and trousers, casual wear) or "indo_western" (kurtis, fusion, Indo-western co-ords). A draped saree or a lehenga is always "ethnic", even in a dark or printed fabric or worn with a belt. List up to 3 main outfit colours using only the allowed colour names. If unsure, choose "indo_western" and fewer colours. Also write "description": one or two short sentences describing ONLY the outfit: colours, fabric feel and outfit type, plus the occasion it suggests. Never describe the person: nothing about face, hair, skin, body, age or looks, and name no details you cannot clearly see.',
            },
          ],
        },
        contents: [{ role: 'user', parts: [imagePart, { text: 'Classify this outfit.' }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 400,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              style: { type: 'STRING', enum: [...OUTFIT_STYLES] },
              colours: { type: 'ARRAY', items: { type: 'STRING', enum: [...OUTFIT_COLOURS] } },
              description: { type: 'STRING' },
            },
            required: ['style', 'colours', 'description'],
          },
        },
      });
      return sanitizeOutfitRead(JSON.parse(out.text));
    } catch {
      return DEFAULT_OUTFIT_READ;
    }
  }

  app.post(
    '/api/stylist/outfit',
    outfitLimit,
    handler(async (req, res) => {
      if (!enabled()) {
        res.status(404).json({ error: 'STYLIST_DISABLED' });
        return;
      }
      const parsed = OutfitBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR' });
        return;
      }
      const raw = Buffer.from(parsed.data.image.data, 'base64');
      const sniffed = sniffImage(raw);
      if (raw.length < 200 || raw.length > MAX_IMAGE_BYTES || sniffed !== parsed.data.image.mimeType) {
        res.status(400).json({ error: 'INVALID_IMAGE', message: 'Please upload a JPEG, PNG or WebP photo under 4 MB.' });
        return;
      }
      const side = imageSide(raw, parsed.data.image.mimeType);
      if (side !== null && side > MAX_IMAGE_SIDE) {
        res.status(400).json({ error: 'INVALID_IMAGE', message: 'Please use a photo no larger than 768 px on its longest side (the app does this for you).' });
        return;
      }
      const note = parsed.data.note ?? '';
      const cacheKey = createHash('sha256').update(raw).update('|').update((parsed.data.sku ?? '').toUpperCase()).update('|').update(note.toLowerCase()).digest('hex');
      const hit = cacheGet(cacheKey);
      if (hit) {
        if (hit.image) await usage.recordImageCacheHit();
        res.json({ ...hit, cached: true });
        return;
      }
      if (!(await usage.takeChat())) {
        res.json({ reply: RESTING_REPLY, products: [], resting: true, aiGenerated: false });
        return;
      }
      const visitor = visitorKey(clientKey(req));
      let stage = chatModel();
      try {
        const { entries, facts } = await world();
        const requested = parsed.data.sku ? entries.find((e) => e.sku.toUpperCase() === parsed.data.sku!.toUpperCase() && buyable(e)) : undefined;
        const intent = parseIntent(note);
        let candidates: CatalogueEntry[] = requested ? [requested] : [];
        const notes: string[] = [];
        if (intent.budgetInr !== null) notes.push(`Budget: at most ${formatInr(intent.budgetInr)}. Recommend only pieces priced at or below it. Write amounts in full rupees, never as 50k.`);
        const imagePart: GeminiPart = { inlineData: { mimeType: parsed.data.image.mimeType, data: parsed.data.image.data } };
        // The photo goes to the chat model ONLY. It returns the outfit style/colours and a short text description of the
        // outfit (never the person); the image model later receives that text and a product photo, never this photo.
        const read = await readOutfit(imagePart);
        if (!requested) {
          // Rank by fit to the outfit first (stock and a stated budget only filter), spread over price groups.
          const sel = selectOutfitCandidates(entries, read, { budgetInr: intent.budgetInr, recent: await recent.counts() });
          candidates = sel.candidates;
          const group = (label: string, list: CatalogueEntry[]) => (list.length ? `${label}: ${list.map((e) => e.sku).join(', ')}` : '');
          notes.push(`The system's guess (when describing, trust the photo over this): ${read.style.replace('_', '-')}${read.colours.length ? ', main colours ' + read.colours.join(' and ') : ''}.`);
          notes.push(`The CATALOGUE below is arranged in price groups; groups with no good match are left out. ${[group('ENTRY-LEVEL', sel.tiers.entry), group('MID-RANGE', sel.tiers.mid), group('PREMIUM', sel.tiers.premium)].filter(Boolean).join('; ')}.`);
          notes.push(
            intent.budgetInr !== null
              ? 'A budget was given: say the suggestions all sit within it.'
              : 'No budget was given: say you are showing a few options across budgets (entry-level, mid-range and premium, only for the groups listed). Do not state any price in the intro.'
          );
        }
        const ctx = buildPromptContext(facts, candidates, notes);
        const ask = requested
          ? `The attached image is my outfit. Describe it in general terms (main colours, fabric feel, outfit type, occasion; no specific details you are unsure of) and tell me how [[${requested.sku}]] goes with it.${note ? ' Note: ' + note : ''}`
          : `The attached image is my outfit. Describe it in general terms (main colours, fabric feel, outfit type, occasion; no specific details you are unsure of) and recommend up to 3 different pieces from the catalogue with reasons tied to the outfit.${note ? ' Note: ' + note : ''}`;
        const out = await groundedTurn([{ role: 'user', parts: [imagePart, { text: ask }] }], ctx, candidates, OUTFIT_PROMPT_ADDENDUM);
        const pick = out.skus[0] ? entries.find((e) => e.sku === out.skus[0]) : undefined;
        await recent.record(out.skus);

        let image: { mimeType: string; data: string } | null = null;
        let imageNote = '';
        let imageResting = false;
        if (pick) {
          const photo = productImageBytes(pick);
          const text =
            'Create one photorealistic fashion image in a refined, minimal Indian fine-jewellery editorial style with soft natural light. ' +
            'Show a generic fashion model, a woman who does not resemble any real person, wearing this outfit: ' + (read.description || 'a tasteful outfit') + ' ' +
            `She is styled with the fine jewellery piece shown in the attached product photo: ${wearInstruction(pick)}. Show it worn exactly that way, and keep its real size small and true to the product photo. ` +
            'Reproduce that jewellery design faithfully: same shape, stones and metal colour, clearly visible. ' +
            'Fill the whole frame with a natural, photographic background and no blank or flat-coloured areas. Do not add text, logos, watermarks or captions.';
          // Up to two attempts: a picture with blank or flat patches is thrown away and retried once. Every generated
          // picture, usable or not, counts toward the daily and per-visitor caps and the budget.
          for (let attempt = 0; attempt < 2 && !image; attempt++) {
            const blocked = await usage.imageBlocker(visitor);
            if (blocked) {
              imageResting = blocked !== 'visitor_cap';
              imageNote = blocked === 'visitor_cap' ? PREVIEW_VISITOR_LIMIT_NOTE : PREVIEW_RESTING_NOTE;
              break;
            }
            stage = imageModel();
            try {
              const parts: GeminiPart[] = [{ text }];
              if (photo) parts.push({ inlineData: photo });
              const gen = await transport(imageModel(), {
                contents: [{ role: 'user', parts }],
                generationConfig: { responseModalities: ['IMAGE'], imageConfig: { imageSize: '1K' } },
              });
              const made = gen.images[0] ?? null;
              if (!made) {
                imageNote = '\n\n' + PREVIEW_UNAVAILABLE_LINE;
                continue;
              }
              await usage.recordImage(visitor, gen.usage);
              const check = await checkPreview(made);
              if (check.ok) {
                image = made;
                imageNote = '';
              } else {
                console.warn(JSON.stringify({ event: 'STYLIST_PREVIEW_REJECTED', reason: check.reason, attempt }));
                imageNote = '\n\n' + PREVIEW_UNAVAILABLE_LINE;
              }
            } catch (err) {
              if (err instanceof GeminiError && err.kind === 'quota') {
                noteQuota(imageModel(), err.status);
                imageResting = true;
                imageNote = PREVIEW_RESTING_NOTE;
                break;
              }
              console.warn(JSON.stringify({ event: 'STYLIST_IMAGE_FAILURE', kind: err instanceof GeminiError ? err.kind : 'error' }));
              imageNote = '\n\n' + PREVIEW_UNAVAILABLE_LINE;
            }
          }
        }
        const body = {
          reply: out.text + imageNote,
          products: cards(out.skus, entries),
          image,
          aiGenerated: image !== null,
          label: image ? OUTFIT_LABEL : undefined,
          previewSku: image && pick ? pick.sku : undefined,
          imageResting: imageResting || undefined,
        };
        // Cache only complete results (a resting/failed preview must be retried later, not replayed).
        if (image || !pick) cacheSet(cacheKey, body);
        res.json(body);
      } catch (err) {
        res.json({ reply: failureReply(err, stage), products: [], resting: true, aiGenerated: false });
      }
    })
  );

  const designer = registerDesignerRoutes(app, {
    transport,
    usage,
    callChat,
    world,
    cards,
    productImageBytes,
    clientKey,
    noteQuota,
    stylistEnabled: enabled,
    store: deps.designStore ?? new MemoryDesignRequestStore(),
    privateDir: deps.designPrivateDir,
    measureChange: deps.designerSeams?.measureChange,
    toWebp: deps.designerSeams?.toWebp,
  });

  return { quotaFailures: () => quotaCount, usage, designer };
}

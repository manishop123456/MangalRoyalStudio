/**
 * AI Stylist routes (public paths /api/v1/stylist/*, mapped to /api/stylist/* by app.ts).
 *
 *   GET  /api/stylist/status   -> { enabled }                       storefront shows the button only when true
 *   POST /api/stylist/chat     -> { reply, products[], resting? }   grounded chat (see stylist-core.ts)
 *   POST /api/stylist/outfit   -> { reply, products[], image?, aiGenerated, label, resting? }
 *
 * Off unless STYLIST_ENABLED=true AND GEMINI_API_KEY is set. Conversations and uploaded photos are never stored.
 * Quota (429) and any other Gemini failure return HTTP 200 with a calm message; quota failures are logged
 * (console JSON line + a throttled AuditLog row STYLIST_QUOTA_EXHAUSTED) so we know when to move to the paid tier.
 */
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
import {
  FALLBACK_REPLY,
  QUICK_ESTIMATE_RE,
  RESTING_REPLY,
  SYSTEM_PROMPT,
  UngroundedReply,
  buildCatalogue,
  buildPromptContext,
  buyable,
  groundReply,
  quickEstimateReply,
  selectCandidates,
  type CatalogueEntry,
  type PolicyFacts,
} from './stylist-core.js';

export const OUTFIT_LABEL =
  'AI-generated style suggestion: an illustration of how a look could come together, not a literal preview of the exact piece.';

const GENERIC_TROUBLE = 'Our AI Stylist is having trouble right now — please try again in a moment, or browse the collection.';

const ChatBody = z
  .object({
    messages: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(600) }).strict())
      .min(1)
      .max(12),
    /** Pieces the customer is looking at (current product page or the cards just shown): used by 'Quick estimate'. */
    focus: z.object({ handles: z.array(z.string().trim().max(160)).max(3) }).strict().optional(),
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
}

const handler = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next);
};

export function registerStylistRoutes(app: Express, deps: StylistDeps): { quotaFailures: () => number } {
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

  // Daily caps protect the free tier (UTC day; Google's own quota resets on Pacific time).
  const usage = { day: '', chat: 0, image: 0 };
  const take = (kind: 'chat' | 'image'): boolean => {
    const today = new Date().toISOString().slice(0, 10);
    if (usage.day !== today) Object.assign(usage, { day: today, chat: 0, image: 0 });
    const cap = Number(kind === 'chat' ? process.env.STYLIST_DAILY_CAP || 1500 : process.env.STYLIST_IMAGE_DAILY_CAP || 60);
    if (usage[kind] >= cap) return false;
    usage[kind] += 1;
    return true;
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
        return await transport(model, body);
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
    candidates: CatalogueEntry[]
  ): Promise<{ text: string; skus: string[] }> {
    let note = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await callChat({
        systemInstruction: { parts: [{ text: `${SYSTEM_PROMPT}\n\n${ctx.text}${note}` }] },
        contents,
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 700,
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
    res.json({ enabled: enabled() });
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
      if (!take('chat')) {
        res.json({ reply: RESTING_REPLY, products: [], resting: true });
        return;
      }
      try {
        const { entries, facts } = await world();
        const lastText = msgs[msgs.length - 1]!.text;
        if (QUICK_ESTIMATE_RE.test(lastText)) {
          // Deterministic, no model call: net weight x gold rate + diamond ct x diamond rate, labelled approximate.
          const wanted = new Set((parsed.data.focus?.handles ?? []).map((h) => h.toLowerCase()));
          const picked = entries.filter((e) => wanted.has(e.handle.toLowerCase()));
          const q = quickEstimateReply(picked);
          res.json({ reply: q.text, products: cards(q.skus, entries), quickEstimate: q.skus.length > 0 });
          return;
        }
        const userText = msgs.filter((m) => m.role === 'user').slice(-3).map((m) => m.text).join(' ');
        const candidates = selectCandidates(entries, userText);
        const ctx = buildPromptContext(facts, candidates);
        const contents: GeminiContent[] = msgs.map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] }));
        const out = await groundedTurn(contents, ctx, candidates);
        res.json({ reply: out.text, products: cards(out.skus, entries) });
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
      if (!take('chat')) {
        res.json({ reply: RESTING_REPLY, products: [], resting: true, aiGenerated: false });
        return;
      }
      let stage = chatModel();
      try {
        const { entries, facts } = await world();
        const note = parsed.data.note ?? '';
        const requested = parsed.data.sku ? entries.find((e) => e.sku.toUpperCase() === parsed.data.sku!.toUpperCase() && buyable(e)) : undefined;
        const candidates = requested ? [requested] : selectCandidates(entries, note || 'earrings pendant ring necklace bracelet');
        const ctx = buildPromptContext(facts, candidates);
        const imagePart: GeminiPart = { inlineData: { mimeType: parsed.data.image.mimeType, data: parsed.data.image.data } };
        const ask = requested
          ? `Here is a photo of my outfit (the image is attached; you can see it, so describe its colours and style briefly). Tell me how ${'[[' + requested.sku + ']]'} could go with it.${note ? ' Note: ' + note : ''}`
          : `Here is a photo of my outfit (the image is attached; you can see it, so describe its colours and style briefly). Suggest up to 3 pieces from the catalogue that would go with it.${note ? ' Note: ' + note : ''}`;
        const out = await groundedTurn([{ role: 'user', parts: [{ text: ask }, imagePart] }], ctx, candidates);
        const pick = out.skus[0] ? entries.find((e) => e.sku === out.skus[0]) : undefined;

        let image: { mimeType: string; data: string } | null = null;
        let imageNote = '';
        if (pick) {
          if (!take('image')) {
            imageNote = ' (The style preview image is resting for today.)';
          } else {
            stage = imageModel();
            try {
              const photo = productImageBytes(pick);
              const parts: GeminiPart[] = [
                {
                  text:
                    'Create one photorealistic fashion reference image in a refined, minimal Indian fine-jewellery editorial style with soft natural light. ' +
                    'Show a woman wearing an outfit that matches the colours, fabric and cut of the FIRST image, styled with the fine jewellery piece shown in the SECOND image, with the jewellery clearly visible. ' +
                    'Use the first image only for the outfit: do not reproduce any real person, face or identity from it. Do not add text, logos, watermarks or captions.',
                },
                imagePart,
              ];
              if (photo) parts.push({ inlineData: photo });
              const gen = await transport(imageModel(), { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['IMAGE', 'TEXT'] } });
              image = gen.images[0] ?? null;
              if (!image) imageNote = ' (I could not create a style preview this time.)';
            } catch (e) {
              if (e instanceof GeminiError && e.kind === 'quota') {
                noteQuota(imageModel(), e.status);
                imageNote = ' (The style preview image is resting for now, but the suggestion above still stands.)';
              } else {
                console.warn(JSON.stringify({ event: 'STYLIST_IMAGE_FAILURE', kind: e instanceof GeminiError ? e.kind : 'error' }));
                imageNote = ' (I could not create a style preview this time.)';
              }
            }
          }
        }
        res.json({ reply: out.text + imageNote, products: cards(out.skus, entries), image, aiGenerated: image !== null, label: image ? OUTFIT_LABEL : undefined });
      } catch (e) {
        res.json({ reply: failureReply(e, stage), products: [], resting: true, aiGenerated: false });
      }
    })
  );

  return { quotaFailures: () => quotaCount };
}

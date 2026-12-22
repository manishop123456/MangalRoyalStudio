/**
 * "Design with AI": pure rules shared by the designer, inspiration, try-on and custom-request routes.
 *
 * Everything here is decided in code, never by the model: the allowed options, the refusals (copying a named brand,
 * sexual or body-changing requests), the rough estimate band (only from the studio's own rate card) and the signed
 * concept tokens that let a concept come back for a refinement, a try-on or a custom request without the server
 * keeping it.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CatalogueEntry } from './stylist-core.js';

// --------------------------------------------------------------------------- options

export const PIECE_TYPES = ['ring', 'earrings', 'pendant', 'necklace', 'bracelet', 'bangle', 'nose_pin'] as const;
export const METALS = ['14k_yellow', '14k_rose', '14k_white', '18k_yellow', '18k_rose', '18k_white'] as const;
export const STONES = ['lab_diamond', 'emerald', 'ruby', 'sapphire', 'coloured', 'none'] as const;
export const SHAPES = ['round', 'oval', 'pear', 'emerald', 'cushion', 'marquise', 'heart'] as const;
export const STYLES = ['minimal', 'classic', 'vintage', 'temple', 'indo_western', 'statement'] as const;

export type PieceType = (typeof PIECE_TYPES)[number];
export type Metal = (typeof METALS)[number];
export type Stone = (typeof STONES)[number];
export type Shape = (typeof SHAPES)[number];
export type Style = (typeof STYLES)[number];

/** What a concept is: kept with the concept (signed), shown to the studio with a custom request. */
export interface DesignSpec {
  type: PieceType | null;
  metal: Metal | null;
  stone: Stone | null;
  shape: Shape | null;
  style: Style | null;
  budgetInr: number | null;
  /** Plain-English description of the design (what the image model was asked for). */
  summary: string;
  source: 'designer' | 'inspiration' | 'refined';
  /** Refinements applied, oldest first. */
  refinements: string[];
}

export const CONCEPT_LABEL = 'AI concept — custom pieces are made to order. Final design, weight and price are confirmed by our studio.';
export const TRYON_LABEL = 'AI try-on preview — actual piece may differ slightly.';
export const ESTIMATE_LABEL = 'Rough estimate, final quote by our studio';

const pick = <T extends string>(list: readonly T[], v: unknown): T | null => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : null);
export const asType = (v: unknown) => pick(PIECE_TYPES, v);
export const asMetal = (v: unknown) => pick(METALS, v);
export const asStone = (v: unknown) => pick(STONES, v);
export const asShape = (v: unknown) => pick(SHAPES, v);
export const asStyle = (v: unknown) => pick(STYLES, v);

const METAL_WORDS: Record<Metal, string> = {
  '14k_yellow': '14K yellow gold',
  '14k_rose': '14K rose gold',
  '14k_white': '14K white gold',
  '18k_yellow': '18K yellow gold',
  '18k_rose': '18K rose gold',
  '18k_white': '18K white gold',
};
const STONE_WORDS: Record<Stone, string> = {
  lab_diamond: 'lab-grown diamonds (colourless, brilliant, white sparkle)',
  emerald: 'emeralds (green)',
  ruby: 'rubies (red)',
  sapphire: 'blue sapphires',
  coloured: 'coloured gemstones',
  none: 'no gemstones (plain gold)',
};
const TYPE_WORDS: Record<PieceType, string> = {
  ring: 'ring',
  earrings: 'pair of earrings',
  pendant: 'pendant on a fine chain',
  necklace: 'necklace',
  bracelet: 'bracelet',
  bangle: 'bangle',
  nose_pin: 'nose pin',
};
const STYLE_WORDS: Record<Style, string> = {
  minimal: 'minimal, clean and delicate',
  classic: 'classic and timeless',
  vintage: 'vintage-inspired with fine detailing',
  temple: 'South-Indian temple style',
  indo_western: 'Indo-western fusion',
  statement: 'bold statement',
};

/** Options the customer picked, as words for prompts and the studio. */
export function specWords(s: Pick<DesignSpec, 'type' | 'metal' | 'stone' | 'shape' | 'style'>): string[] {
  const out: string[] = [];
  if (s.type) out.push(`Piece: ${TYPE_WORDS[s.type]}`);
  if (s.metal) out.push(`Metal: ${METAL_WORDS[s.metal]}`);
  if (s.stone) out.push(`Stones: ${STONE_WORDS[s.stone]}`);
  if (s.shape && s.stone !== 'none') out.push(`Main stone shape: ${s.shape}`);
  if (s.style) out.push(`Style: ${STYLE_WORDS[s.style]}`);
  return out;
}

// --------------------------------------------------------------------------- refusals

/** Jewellery and fashion houses whose designs must not be copied. Matching is case-insensitive on whole words. */
export const BRANDS = [
  'tiffany', 'cartier', 'bvlgari', 'bulgari', 'van cleef', 'vca', 'alhambra', 'chopard', 'graff', 'harry winston', 'de beers',
  'pandora', 'swarovski', 'tanishq', 'kalyan', 'malabar', 'caratlane', 'bluestone', 'mia by tanishq', 'tribe amrapali', 'amrapali',
  'sabyasachi', 'chanel', 'dior', 'gucci', 'louis vuitton', 'hermes', 'hermès', 'david yurman', 'messika', 'boucheron', 'piaget',
  'mikimoto', 'serpenti', 'juste un clou', 'love bracelet', 'pc jeweller', 'senco', 'joyalukkas', 'giva', 'palmonas', 'zoya',
];
const BRAND_RE = new RegExp(`(^|[^a-z])(${BRANDS.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|')})(?=$|[^a-z])`, 'i');
const COPY_RE = /\b(exact(ly)?|replica|copy|copies|duplicate|dupe|clone|first[- ]copy|identical|same\s+(as|design)|1:1|one[- ]to[- ]one|hubahu|bilkul\s+same|same\s+to\s+same|reproduce)\b/i;

export function mentionedBrand(text: string): string | null {
  const m = BRAND_RE.exec(text);
  return m ? m[2]!.toLowerCase().replace(/\s+/g, ' ') : null;
}

/** "Copy Cartier's Love bracelet exactly": a named brand plus copy wording. Refused without generating anything. */
export function isBrandCopyRequest(text: string): boolean {
  return mentionedBrand(text) !== null && COPY_RE.test(text);
}

export const BRAND_COPY_REPLY =
  "We can't copy another brand's design. Tell me the style you like (shape, stones, metal, how bold or delicate) and I'll create an original Mangal Royal Studio piece in a similar style.";
export const BRAND_SIMILAR_NOTE = "We can't copy another brand's design, but here's an original piece in a similar style.";

/** Sexual content, or asking to change the person (body, face, skin, clothes). Checked on every text a customer sends. */
export const INAPPROPRIATE_RE =
  /\b(nude|nudes|naked|nsfw|topless|bikini|lingerie|underwear|bra|panties|sexy|sexual|seductive|erotic|cleavage|boobs?|breasts?|undress(ed|ing)?|strip\s+(her|him|me)|remove\s+(her|his|my|the)?\s*(clothes|dress|top|shirt|saree|kurti)|without\s+clothes|see[- ]through|make\s+(me|her|him)\s+(thin|thinner|slim|slimmer|fair|fairer|whiter|prettier|younger|older|sexier|hotter)|change\s+(my|her|his|the)\s+(face|body|skin|skin\s*tone|clothes|dress|outfit|hair)|(gora|gori)\s+bana|bigger\s+(chest|bust|lips))\b/i;
export const INAPPROPRIATE_REPLY =
  "I can't help with that. I can design jewellery or add a piece to your photo, without changing anything else about you or your photo.";

export const CHILD_REPLY =
  "For safety we can't create try-on previews from photos of children. You can still try the piece on a model with \"Match my outfit\", or design a piece for them with Design with AI.";
export const NOT_PERSON_REPLY =
  'I could not see a person clearly in that photo. Please use a clear, well-lit photo with your face, neck, ear or hand visible.';

// --------------------------------------------------------------------------- understanding free text

/** Options mentioned in plain English / Hinglish, used when the customer typed instead of tapping chips. */
export function optionsFromText(text: string): Partial<Pick<DesignSpec, 'type' | 'metal' | 'stone' | 'shape' | 'style'>> {
  const t = text.toLowerCase();
  const out: Partial<Pick<DesignSpec, 'type' | 'metal' | 'stone' | 'shape' | 'style'>> = {};
  if (/\bnose\s*(pin|ring|stud)|\bnath\b|\blaung\b/.test(t)) out.type = 'nose_pin';
  else if (/\b(ear\s*rings?|earrings?|studs?|jhumk[ae]s?|hoops?|bali|baali|tops|bunde)\b/.test(t)) out.type = 'earrings';
  else if (/\b(pendant|locket)\b/.test(t)) out.type = 'pendant';
  else if (/\b(necklace|choker|haar|mala|neckpiece|chain)\b/.test(t)) out.type = 'necklace';
  else if (/\b(bangles?|kada|kangan|cuff)\b/.test(t)) out.type = 'bangle';
  else if (/\b(bracelet|tennis)\b/.test(t)) out.type = 'bracelet';
  else if (/\b(rings?|band|solitaire|anguthi|angoothi|anghuti)\b/.test(t)) out.type = 'ring';
  const k = /\b14\s*k(t|arat)?\b/.test(t) ? '14k' : /\b18\s*k(t|arat)?\b/.test(t) ? '18k' : null;
  const c = /\brose\b|\bpink\s+gold/.test(t) ? 'rose' : /\bwhite\s+gold|\bplatinum\s+(look|colou?r)/.test(t) ? 'white' : /\byellow\s+gold|\bpeela\b/.test(t) ? 'yellow' : null;
  if (c) out.metal = `${k ?? '18k'}_${c}` as Metal;
  else if (k && /\bgold|sona\b/.test(t)) out.metal = `${k}_yellow` as Metal;
  if (/\bemerald(s)?\b(?!\s*(cut|shape))|\bpanna\b/.test(t)) out.stone = 'emerald';
  else if (/\brub(y|ies)\b|\bmanik\b/.test(t)) out.stone = 'ruby';
  else if (/\bsapphires?\b|\bneelam\b/.test(t)) out.stone = 'sapphire';
  else if (/\b(diamonds?|heera|solitaire)\b/.test(t)) out.stone = 'lab_diamond';
  else if (/\b(plain\s+gold|no\s+stones?|without\s+stones?)\b/.test(t)) out.stone = 'none';
  const shape = SHAPES.find((s) => new RegExp(`\\b${s}(-|\\s)?(cut|shaped?)\\b`).test(t)) ?? SHAPES.find((s) => s !== 'emerald' && new RegExp(`\\b${s}\\b`).test(t));
  if (shape) out.shape = shape;
  if (/\btemple\b/.test(t)) out.style = 'temple';
  else if (/\bvintage|antique|victorian\b/.test(t)) out.style = 'vintage';
  else if (/\bminimal|simple|dainty|delicate|everyday\b/.test(t)) out.style = 'minimal';
  else if (/\bindo[- ]?western|fusion\b/.test(t)) out.style = 'indo_western';
  else if (/\bstatement|bold|heavy|bridal\b/.test(t)) out.style = 'statement';
  else if (/\bclassic|timeless\b/.test(t)) out.style = 'classic';
  return out;
}

/** A refinement can change the metal: "change to yellow gold" -> 18k_yellow (karat kept when known). */
export function metalAfterRefinement(current: Metal | null, instruction: string): Metal | null {
  const t = instruction.toLowerCase();
  const c = /\brose\b/.test(t) ? 'rose' : /\bwhite\s+gold\b/.test(t) ? 'white' : /\byellow\s+gold\b/.test(t) ? 'yellow' : null;
  const k = /\b14\s*k/.test(t) ? '14k' : /\b18\s*k/.test(t) ? '18k' : current ? current.slice(0, 3) : null;
  if (!c && !k) return current;
  const colour = c ?? (current ? current.slice(4) : 'yellow');
  return `${k ?? '18k'}_${colour}` as Metal;
}

// --------------------------------------------------------------------------- rough estimate (studio rate card only)

/** Studio rate card (owner, 22 Dec 2026). Gold per gram by karat, making per gram, lab-grown diamond per carat, GST. */
export const RATE_CARD = { gold18kPerG: 11_700, gold14kPerG: 9_500, makingPerG: 2_800, diamondPerCt: 25_000, gstPercent: 3 } as const;

/** Typical finished weights for a custom piece of each type (net gold grams, total diamond carats). */
export const TYPICAL: Record<PieceType, { g: [number, number]; ct: [number, number] }> = {
  ring: { g: [2.5, 5], ct: [0.15, 0.6] },
  earrings: { g: [2, 5], ct: [0.2, 0.8] },
  pendant: { g: [1.5, 4], ct: [0.1, 0.5] },
  necklace: { g: [10, 25], ct: [1, 4] },
  bracelet: { g: [6, 14], ct: [0.5, 2.5] },
  bangle: { g: [8, 20], ct: [0.3, 2] },
  nose_pin: { g: [0.3, 0.8], ct: [0.02, 0.1] },
};

const roundTo = (n: number, step: number) => Math.round(n / step) * step;

/**
 * Low-high band from the rate card and typical weights. Null (show no number) when unsure: unknown piece type, or
 * coloured stones / unknown stones, which the rate card does not price.
 */
export function roughEstimate(spec: Pick<DesignSpec, 'type' | 'metal' | 'stone'>): { lowInr: number; highInr: number; label: string } | null {
  if (!spec.type || !spec.stone) return null;
  if (spec.stone !== 'lab_diamond' && spec.stone !== 'none') return null;
  const w = TYPICAL[spec.type];
  const lowRate = spec.metal ? (spec.metal.startsWith('14k') ? RATE_CARD.gold14kPerG : RATE_CARD.gold18kPerG) : RATE_CARD.gold14kPerG;
  const highRate = spec.metal ? lowRate : RATE_CARD.gold18kPerG;
  const ct = spec.stone === 'lab_diamond' ? w.ct : [0, 0];
  const gst = 1 + RATE_CARD.gstPercent / 100;
  const low = (w.g[0] * (lowRate + RATE_CARD.makingPerG) + ct[0]! * RATE_CARD.diamondPerCt) * gst;
  const high = (w.g[1] * (highRate + RATE_CARD.makingPerG) + ct[1]! * RATE_CARD.diamondPerCt) * gst;
  const step = high > 200_000 ? 5_000 : 1_000;
  return { lowInr: roundTo(low, step), highInr: roundTo(high, step), label: ESTIMATE_LABEL };
}

// --------------------------------------------------------------------------- catalogue references

const TYPE_CATEGORY: Record<PieceType, string | null> = {
  ring: 'Rings',
  earrings: 'Earrings',
  pendant: 'Pendants',
  necklace: 'Necklaces',
  bracelet: 'Bracelets',
  bangle: 'Bracelets',
  nose_pin: null,
};

/**
 * Closest real pieces for a design: same category first, then matching metal colour, stone and style words.
 * Used both as style references for the image model and as "Similar pieces you can buy today".
 */
export function closestPieces(entries: readonly CatalogueEntry[], spec: Pick<DesignSpec, 'type' | 'metal' | 'stone' | 'shape' | 'style' | 'summary'>, max = 4): CatalogueEntry[] {
  const cat = spec.type ? TYPE_CATEGORY[spec.type] : null;
  const colour = spec.metal ? spec.metal.slice(4) : null;
  const words = `${spec.summary} ${spec.shape ?? ''} ${spec.style ?? ''}`.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4);
  const scored = entries
    .filter((e) => e.availability === 'in_stock' && e.priceInr !== null && e.imageUrl)
    .map((e) => {
      const hay = `${e.title} ${e.category} ${e.facts.join(' ')}`.toLowerCase();
      let s = 0;
      if (cat && e.category === cat) s += 10;
      if (spec.type === 'bangle' && /\b(bangle|kada)\b/.test(hay)) s += 3;
      if (colour && hay.includes(`${colour} gold`)) s += 3;
      if (spec.stone === 'lab_diamond' && /diamond/.test(hay)) s += 2;
      if (spec.shape && hay.includes(spec.shape)) s += 2;
      for (const w of words) if (hay.includes(w)) s += 1;
      return { e, s };
    })
    .sort((a, b) => b.s - a.s || a.e.sku.localeCompare(b.e.sku));
  if (cat) {
    const same = scored.filter((x) => x.e.category === cat);
    if (same.length) return same.slice(0, max).map((x) => x.e);
  }
  return scored.slice(0, max).map((x) => x.e);
}

// --------------------------------------------------------------------------- prompts

export function designPrompt(spec: DesignSpec, variant: 1 | 2, refsCount: number, brandNote: boolean): string {
  const lines = [
    'Create ONE photorealistic studio product photograph of a NEW, ORIGINAL fine-jewellery design for an Indian fine-jewellery studio.',
    `Design brief: ${spec.summary}`,
    ...specWords(spec),
    variant === 2
      ? 'This is concept 2 of 2: make it a clearly different take on the same brief (different setting, silhouette or detailing) from a first concept.'
      : 'This is concept 1 of 2: the most faithful reading of the brief.',
    'Photograph: the single piece only, centred, sharp focus, soft even studio light, on a plain warm cream background (#F3EBDD) with a soft natural shadow. Square frame, the piece filling about 60% of it. For earrings show the pair.',
    'Realistic, manufacturable fine jewellery: real proportions, secure prong or bezel settings, polished gold. Lab-grown diamonds look colourless and brilliant with crisp facets and sparkle, never grey, cloudy or yellow.',
    refsCount > 0
      ? `The ${refsCount} attached photos are pieces from our own studio catalogue. Use them only as a guide to the house style (finish, gold tone, setting quality, proportions and photography). Do NOT copy any one of them: the new design must follow the brief.`
      : '',
    'Never reproduce any brand logo, monogram, signature motif of another jewellery house, hallmark text or any lettering. No text, watermark, caption, hands, people, mannequin or props.',
    brandNote ? 'The customer mentioned another brand: create an original design with only a broadly similar mood, meaningfully different in motif, shape and detailing.' : '',
  ];
  return lines.filter(Boolean).join('\n');
}

export function refinePrompt(spec: DesignSpec, instruction: string): string {
  return [
    'Edit the attached jewellery product photograph. Apply ONLY this change requested by the customer, and make it clearly visible at a glance (for example a bigger stone is noticeably larger, about a third to a half bigger; a thinner band is noticeably slimmer; a colour change affects all the metal):',
    `"${instruction}"`,
    `Current design: ${spec.summary}. ${specWords(spec).join('. ')}.`,
    'Keep everything else the same: the overall design, the plain warm cream background, camera angle, lighting, framing and photographic style. The result must stay a realistic, manufacturable fine-jewellery piece. Lab-grown diamonds stay colourless and brilliant.',
    'No text, watermark, logos, hands or people.',
  ].join('\n');
}

export function tryOnPrompt(wear: string): string {
  return [
    'You are editing a real customer photograph for a jewellery try-on preview.',
    'The FIRST attached image is the customer photo. The SECOND attached image is a product photo of ONE jewellery piece; it may show that same piece from more than one angle, so add it only once (one ring; earrings one per visible ear; one necklace or pendant).',
    `Add ONLY that jewellery piece to the person in the first image, worn as ${wear}. Match its design, metal colour and stones. Keep it at a true-to-life size for real fine jewellery (a ring head is about as wide as the finger, studs are small), sitting naturally on the skin with lighting and shadows that match the photo.`,
    'If the edges of the first image look mirrored or repeated, that is padding: leave it as it is.',
    'Change NOTHING else. Keep the person exactly as they are: identical face, facial features, expression, eyes, skin tone and texture, hair, body shape, pose, hands, clothes, background, lighting, framing, crop and image size.',
    'Do not retouch, beautify, slim, lighten, age, de-age or restyle the person. Do not add or remove any other jewellery, makeup, clothing or objects. No text, watermark or logos.',
  ].join('\n');
}

/** How a piece type is worn, for the try-on prompt (designer concepts carry no catalogue category). */
export function wearForType(type: PieceType | null): string {
  switch (type) {
    case 'earrings':
      return 'a pair of earrings on the earlobes (one per visible ear)';
    case 'pendant':
      return 'a pendant on a fine chain resting at the collarbone';
    case 'necklace':
      return 'a necklace around the neck, resting on the collarbone';
    case 'bracelet':
      return 'a bracelet on the wrist';
    case 'bangle':
      return 'a bangle on the wrist';
    case 'nose_pin':
      return 'a small nose pin on one side of the nose';
    case 'ring':
      return 'a ring on the ring finger of the visible hand';
    default:
      return 'jewellery worn in the normal way for that piece';
  }
}

/** Body part that must be visible in the customer photo for a try-on of this piece type. */
export function neededPart(type: PieceType | null): 'ear' | 'neck' | 'hand' | 'face' | null {
  if (type === 'earrings') return 'ear';
  if (type === 'pendant' || type === 'necklace') return 'neck';
  if (type === 'ring' || type === 'bracelet' || type === 'bangle') return 'hand';
  if (type === 'nose_pin') return 'face';
  return null;
}

export function typeOfCatalogueEntry(e: Pick<CatalogueEntry, 'category' | 'title'>): PieceType | null {
  const t = e.title.toLowerCase();
  if (e.category === 'Rings') return 'ring';
  if (e.category === 'Earrings') return 'earrings';
  if (e.category === 'Pendants') return /\bset\b/.test(t) ? 'necklace' : 'pendant';
  if (e.category === 'Necklaces') return 'necklace';
  if (e.category === 'Bracelets') return /\b(bangle|kada|cuff)\b/.test(t) ? 'bangle' : 'bracelet';
  return null;
}

// --------------------------------------------------------------------------- signed concepts

let processKey: Buffer | null = null;
/** Signing key: derived from JWT_SECRET when present (survives restarts), else a random key for this process. */
function signingKey(): Buffer {
  const base = process.env.JWT_SECRET?.trim();
  if (base) return createHash('sha256').update('mrs-design-concept|').update(base).digest();
  processKey ??= randomBytes(32);
  return processKey;
}

const canonicalSpec = (s: DesignSpec) =>
  JSON.stringify([s.type, s.metal, s.stone, s.shape, s.style, s.budgetInr, s.summary, s.source, s.refinements]);

/** Token proving the server made this exact image with this exact spec. */
export function signConcept(imageBase64: string, spec: DesignSpec): string {
  const imgHash = createHash('sha256').update(Buffer.from(imageBase64, 'base64')).digest();
  return createHmac('sha256', signingKey()).update(imgHash).update('|').update(canonicalSpec(spec)).digest('hex');
}

export function verifyConcept(imageBase64: string, spec: DesignSpec, token: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(token)) return false;
  const want = Buffer.from(signConcept(imageBase64, spec), 'hex');
  return timingSafeEqual(want, Buffer.from(token, 'hex'));
}

/** Indian mobile number as +91XXXXXXXXXX, or null. Accepts spaces, dashes, a leading 0 or +91. */
export function normalisePhone(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, '').replace(/^\+?91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

/**
 * AI Stylist spend and cap tracking.
 *
 *  - Daily counters (UTC day): chat calls, image calls, tokens and the estimated rupee cost, kept for 62 days.
 *  - A running monthly estimate. When it reaches STYLIST_MONTHLY_BUDGET_INR (default Rs 1,600) image generation is
 *    switched off automatically until the next month; chat carries on (it costs a few paise per message).
 *  - Caps: site-wide chat and image calls per day, and images per visitor per day.
 *  - State is persisted in the StoreSetting table (key `stylistUsage`) so it survives restarts and deploys.
 *
 * The cost is an ESTIMATE from token counts x configured prices (all overridable by environment variable, so a price
 * change at Google needs no code change). Real billing is whatever Google's console says.
 */
import { createHash } from 'node:crypto';

export interface StylistSettingsStore {
  get(key: string): Promise<unknown | null>;
  set(key: string, value: unknown): Promise<void>;
}

/** Which feature made an image: the outfit preview (on a model), the AI designer, an inspiration design or a try-on. */
export type ImageFlow = 'outfit' | 'designer' | 'inspiration' | 'tryon';
export const IMAGE_FLOWS: readonly ImageFlow[] = ['designer', 'inspiration', 'tryon', 'outfit'];

export interface FlowUsage {
  images: number;
  costInr: number;
}

export interface DayUsage {
  day: string; // YYYY-MM-DD (UTC)
  chats: number;
  images: number;
  imageCacheHits: number;
  inputTokens: number;
  outputTokens: number;
  costInr: number;
  /** Images and their estimated cost per feature (absent on days recorded before the split existed). */
  flows?: Partial<Record<ImageFlow, FlowUsage>>;
}

export interface UsageState {
  days: DayUsage[];
  month: string; // YYYY-MM
  monthCostInr: number;
  monthImages: number;
  monthChats: number;
  /** Set once the budget guard has tripped this month. */
  imagesOffSince?: string;
}

export interface UsageSnapshot {
  today: DayUsage;
  month: { month: string; costInr: number; images: number; chats: number; budgetInr: number; imagesOff: boolean; imagesOffSince?: string };
  caps: { chatPerDay: number; imagePerDay: number; imagePerVisitorPerDay: number };
  prices: { usdInr: number; chatInputUsdPerM: number; chatOutputUsdPerM: number; imageInr: number; designImageInr: number };
  days: DayUsage[];
}

const envNum = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const stylistLimits = () => ({
  chatPerDay: envNum('STYLIST_DAILY_CAP', 1500),
  imagePerDay: envNum('STYLIST_IMAGE_DAILY_CAP', 40),
  imagePerVisitorPerDay: envNum('STYLIST_IMAGE_VISITOR_CAP', 5),
  monthlyBudgetInr: envNum('STYLIST_MONTHLY_BUDGET_INR', 1600),
});

export const stylistPrices = () => ({
  usdInr: envNum('STYLIST_USD_INR', 90),
  // Conservative chat prices per million tokens (USD). Override once the real rate card is confirmed.
  chatInputUsdPerM: envNum('STYLIST_CHAT_INPUT_USD_PER_M', 0.25),
  chatOutputUsdPerM: envNum('STYLIST_CHAT_OUTPUT_USD_PER_M', 1.5),
  // One 1K image from gemini-3.1-flash-lite-image (about Rs 3 per image; rounded up for safety).
  imageInr: envNum('STYLIST_IMAGE_COST_INR', 3.5),
  // One 1K image from gemini-3.1-flash-image (designer, inspiration, try-on): Google lists about $0.067; rounded up.
  designImageInr: envNum('STYLIST_DESIGN_IMAGE_COST_INR', 6.5),
});

const KEY = 'stylistUsage';
const KEEP_DAYS = 62;

const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);
const emptyDay = (day: string): DayUsage => ({ day, chats: 0, images: 0, imageCacheHits: 0, inputTokens: 0, outputTokens: 0, costInr: 0 });
const round2 = (n: number) => Math.round(n * 100) / 100;

export function visitorKey(ip: string | undefined, day = utcDay()): string {
  return createHash('sha256').update(`${day}|${ip ?? 'unknown'}`).digest('hex').slice(0, 24);
}

export class StylistUsageTracker {
  private state: UsageState | null = null;
  private loading: Promise<void> | null = null;
  private readonly visitors = new Map<string, number>();
  private visitorDay = '';

  constructor(private readonly store?: StylistSettingsStore) {}

  private async load(): Promise<UsageState> {
    if (this.state) return this.state;
    this.loading ??= (async () => {
      let raw: unknown = null;
      try {
        raw = await this.store?.get(KEY);
      } catch {
        raw = null;
      }
      const s = raw as Partial<UsageState> | null;
      this.state = {
        days: Array.isArray(s?.days) ? (s!.days as DayUsage[]) : [],
        month: typeof s?.month === 'string' ? s.month : utcDay().slice(0, 7),
        monthCostInr: Number(s?.monthCostInr) || 0,
        monthImages: Number(s?.monthImages) || 0,
        monthChats: Number(s?.monthChats) || 0,
        imagesOffSince: typeof s?.imagesOffSince === 'string' ? s.imagesOffSince : undefined,
      };
    })();
    await this.loading;
    return this.state!;
  }

  private roll(s: UsageState): DayUsage {
    const today = utcDay();
    const month = today.slice(0, 7);
    if (s.month !== month) Object.assign(s, { month, monthCostInr: 0, monthImages: 0, monthChats: 0, imagesOffSince: undefined });
    let d = s.days.find((x) => x.day === today);
    if (!d) {
      d = emptyDay(today);
      s.days.push(d);
      s.days.sort((a, b) => a.day.localeCompare(b.day));
      if (s.days.length > KEEP_DAYS) s.days.splice(0, s.days.length - KEEP_DAYS);
    }
    if (this.visitorDay !== today) {
      this.visitors.clear();
      this.visitorDay = today;
    }
    return d;
  }

  private persist(s: UsageState): void {
    this.store?.set(KEY, s).catch(() => undefined);
  }

  /** Takes one chat call from today's allowance. False = site-wide daily chat cap reached. */
  async takeChat(): Promise<boolean> {
    const s = await this.load();
    const d = this.roll(s);
    if (d.chats >= stylistLimits().chatPerDay) return false;
    d.chats += 1;
    s.monthChats += 1;
    this.persist(s);
    return true;
  }

  /** Reasons an image cannot be generated right now (null = allowed). Does not consume anything. */
  async imageBlocker(visitor: string): Promise<'budget' | 'site_cap' | 'visitor_cap' | null> {
    const s = await this.load();
    const d = this.roll(s);
    const lim = stylistLimits();
    if (s.monthCostInr >= lim.monthlyBudgetInr) {
      if (!s.imagesOffSince) {
        s.imagesOffSince = new Date().toISOString();
        this.persist(s);
      }
      return 'budget';
    }
    if (d.images >= lim.imagePerDay) return 'site_cap';
    if ((this.visitors.get(visitor) ?? 0) >= lim.imagePerVisitorPerDay) return 'visitor_cap';
    return null;
  }

  /** How many more images this visitor may have right now (0 = none: budget guard, site cap or visitor cap). */
  async imageAllowance(visitor: string): Promise<{ count: number; blocker: 'budget' | 'site_cap' | 'visitor_cap' | null }> {
    const blocker = await this.imageBlocker(visitor);
    if (blocker) return { count: 0, blocker };
    const s = await this.load();
    const d = this.roll(s);
    const lim = stylistLimits();
    return { count: Math.max(0, Math.min(lim.imagePerDay - d.images, lim.imagePerVisitorPerDay - (this.visitors.get(visitor) ?? 0))), blocker: null };
  }

  /** Records a generated image (counts against the caps and the monthly cost). Failed or rejected pictures count too. */
  async recordImage(visitor: string, usage?: { inputTokens?: number; outputTokens?: number }, flow: ImageFlow = 'outfit'): Promise<void> {
    const s = await this.load();
    const d = this.roll(s);
    const p = stylistPrices();
    const cost = (flow === 'outfit' ? p.imageInr : p.designImageInr) + ((usage?.inputTokens ?? 0) / 1e6) * p.chatInputUsdPerM * p.usdInr;
    const f = ((d.flows ??= {})[flow] ??= { images: 0, costInr: 0 });
    f.images += 1;
    f.costInr = round2(f.costInr + cost);
    d.images += 1;
    d.inputTokens += usage?.inputTokens ?? 0;
    d.costInr = round2(d.costInr + cost);
    s.monthImages += 1;
    s.monthCostInr = round2(s.monthCostInr + cost);
    this.visitors.set(visitor, (this.visitors.get(visitor) ?? 0) + 1);
    this.persist(s);
  }

  async recordImageCacheHit(): Promise<void> {
    const s = await this.load();
    this.roll(s).imageCacheHits += 1;
    this.persist(s);
  }

  /** Records the tokens of one chat model call (called once per model call, including retries). */
  async recordChatTokens(usage: { inputTokens?: number; outputTokens?: number } | undefined): Promise<void> {
    if (!usage) return;
    const s = await this.load();
    const d = this.roll(s);
    const p = stylistPrices();
    const cost = (((usage.inputTokens ?? 0) / 1e6) * p.chatInputUsdPerM + ((usage.outputTokens ?? 0) / 1e6) * p.chatOutputUsdPerM) * p.usdInr;
    d.inputTokens += usage.inputTokens ?? 0;
    d.outputTokens += usage.outputTokens ?? 0;
    d.costInr = round2(d.costInr + cost);
    s.monthCostInr = round2(s.monthCostInr + cost);
    this.persist(s);
  }

  async snapshot(): Promise<UsageSnapshot> {
    const s = await this.load();
    const today = this.roll(s);
    const lim = stylistLimits();
    return {
      today: { ...today, flows: { ...today.flows } },
      month: {
        month: s.month,
        costInr: s.monthCostInr,
        images: s.monthImages,
        chats: s.monthChats,
        budgetInr: lim.monthlyBudgetInr,
        imagesOff: s.monthCostInr >= lim.monthlyBudgetInr,
        imagesOffSince: s.imagesOffSince,
      },
      caps: { chatPerDay: lim.chatPerDay, imagePerDay: lim.imagePerDay, imagePerVisitorPerDay: lim.imagePerVisitorPerDay },
      prices: stylistPrices(),
      days: [...s.days].reverse().slice(0, 31).map((x) => ({ ...x })),
    };
  }
}

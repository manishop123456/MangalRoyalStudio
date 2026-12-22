/**
 * Site-wide memory of the pieces the stylist showed in its last ~20 sessions (chat answers and outfit matches).
 * Outfit ranking lowers pieces that appear here (a soft penalty, see selectOutfitCandidates) so the same few pieces do
 * not dominate. Persisted in the StoreSetting table (key `stylistRecentPicks`) so it survives restarts; holds SKUs only.
 */
import type { StylistSettingsStore } from './usage-tracker.js';

const KEY = 'stylistRecentPicks';
export const RECENT_SESSIONS = 20;

export class RecentPicks {
  private sessions: string[][] | null = null;
  private loading: Promise<void> | null = null;

  constructor(private readonly store?: StylistSettingsStore) {}

  private async load(): Promise<string[][]> {
    if (this.sessions) return this.sessions;
    this.loading ??= (async () => {
      let raw: unknown = null;
      try {
        raw = await this.store?.get(KEY);
      } catch {
        raw = null;
      }
      const list = Array.isArray((raw as { sessions?: unknown } | null)?.sessions) ? ((raw as { sessions: unknown[] }).sessions as unknown[]) : [];
      this.sessions = list.filter(Array.isArray).map((s) => (s as unknown[]).map(String).slice(0, 6)).slice(-RECENT_SESSIONS);
    })();
    await this.loading;
    return this.sessions!;
  }

  /** sku -> number of recent sessions that showed it. */
  async counts(): Promise<Map<string, number>> {
    const m = new Map<string, number>();
    for (const s of await this.load()) for (const sku of new Set(s)) m.set(sku, (m.get(sku) ?? 0) + 1);
    return m;
  }

  async record(skus: readonly string[]): Promise<void> {
    if (!skus.length) return;
    const list = await this.load();
    list.push([...skus]);
    if (list.length > RECENT_SESSIONS) list.splice(0, list.length - RECENT_SESSIONS);
    this.store?.set(KEY, { sessions: list }).catch(() => undefined);
  }
}

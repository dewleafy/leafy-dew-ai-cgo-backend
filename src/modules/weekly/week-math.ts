// The weekly review runs on Sunday at 6 pm India time. Pure, so it can be tested.
export const REVIEW_HOUR = 18;
export const MAX_ITEMS = 5;
export const MAX_FAILURES = 3;
const IST = 5.5 * 3600000;

// The most recent Sunday 6 pm (India) at or before now.
export function reviewStart(now: Date): Date {
  const india = new Date(now.getTime() + IST);
  const sunday = Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), india.getUTCDate() - india.getUTCDay(), REVIEW_HOUR);
  return new Date((sunday > india.getTime() ? sunday - 7 * 86400000 : sunday) - IST);
}

export type Ranked = { key: string; rank: number; asin?: string };

// At most five, the most important first, and only one change per product.
export function pickItems<T extends Ranked>(items: T[], max = MAX_ITEMS): T[] {
  const seen = new Set<string>();
  return [...items].sort((a, b) => b.rank - a.rank).filter((i) => {
    const id = i.asin || i.key;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }).slice(0, max);
}

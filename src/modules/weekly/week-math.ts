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

export const REWRITES_PER_WEEK = 3;
export const TITLE_LIMIT = 75;

export type Candidate = { asin: string; sku: string; title: string; visits: number; searches: boolean };

// Which products get new text this week: the most visited ones whose title is too long or that have
// buyer searches to use, leaving out products with a change already being measured or waiting.
export function pickForRewrite(all: Candidate[], busy: Set<string>): Candidate[] {
  return all
    .filter((c) => !busy.has(c.asin) && (c.title.length > TITLE_LIMIT || c.searches))
    .sort((a, b) => b.visits - a.visits);
}

export const MAX_URGENT = 3;

export type Slow = { sku: string; asin: string | null; name: string; case: string; headline: string; problems: string[]; step: string; quantity: number | null; gaveUp?: string };

// Which slow products go on the owner's list: falling views first, then stopped sellers, then
// products whose seven-day recovery plan ended with no order.
export function pickUrgent(all: Slow[], busy: Set<string>, max = MAX_URGENT): Slow[] {
  const rank = (s: Slow) => (s.case === "FADING" ? 3 : s.case === "STOPPED_SELLING" ? 2 : s.gaveUp ? 1 : 0);
  return all
    .filter((s) => rank(s) > 0 && (s.quantity ?? 0) >= 2 && !busy.has(s.sku) && !(s.asin && busy.has(s.asin)))
    .sort((a, b) => rank(b) - rank(a))
    .slice(0, max);
}

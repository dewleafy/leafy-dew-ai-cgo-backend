// Pure formulas for the product scorecard (F1, F2, F5, F6 and the safe bid). No database access.

const r2 = (v: number) => Math.round(v * 100) / 100;

export const MIN_VISITS_TO_JUDGE = 100;
export const MIN_CLICKS_TO_JUDGE = 30;
export const MIN_SETTLED_UNITS = 5;

export type Rate = { rate: number; low: number; high: number; n: number };

// F1 rate with its F2 Wilson 95% range. Rates are fractions (0.01 = 1%).
export function wilson(successes: number, trials: number): Rate | null {
  if (trials <= 0 || successes < 0 || successes > trials) return null;
  const z = 1.96;
  const p = successes / trials;
  const z2n = (z * z) / trials;
  const centre = p + z2n / 2;
  const spread = z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials));
  return { rate: p, low: Math.max((centre - spread) / (1 + z2n), 0), high: Math.min((centre + spread) / (1 + z2n), 1), n: trials };
}

export function ratio(a: number, b: number): number | null {
  return b > 0 ? a / b : null;
}

// F5. Null when there is no price; zero when the product makes no money even before ads.
export function breakEven(profitBeforeAds: number, price: number): { acos: number; roas: number | null } | null {
  if (price <= 0) return null;
  const acos = Math.max(profitBeforeAds / price, 0);
  return { acos, roas: acos > 0 ? r2(1 / acos) : null };
}

// Highest price per click that does not lose money: share of clicks that buy x profit before ads per order.
export function safeBid(orders: number, clicks: number, profitBeforeAds: number): { bid: number; low: number; high: number } | null {
  if (clicks < MIN_CLICKS_TO_JUDGE) return null;
  const range = wilson(orders, clicks);
  if (!range) return null;
  const at = (rate: number) => r2(rate * Math.max(profitBeforeAds, 0));
  return { bid: at(range.rate), low: at(range.low), high: at(range.high) };
}

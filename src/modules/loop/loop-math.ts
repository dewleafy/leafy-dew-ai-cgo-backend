// Pure rules for closing the loop: did a change work, and how often do changes of this kind work.
import { MIN_CLICKS_TO_JUDGE, MIN_VISITS_TO_JUDGE } from "../scorecard/scorecard-math";

export const TRIAL_DAYS = 14;
const MIN_VIEWS_TO_JUDGE = 1000;

export type WindowStats = { days: number; visits: number; units: number; impressions: number; clicks: number; adSpend: number; adSales: number };
export type Verdict = { result: "WON" | "LOST" | "INCONCLUSIVE"; text: string };

// Win rate = (wins + 1) / (tests + 2).
export const winRate = (wins: number, tests: number) => (wins + 1) / (tests + 2);

// F15: is the change bigger than chance? Above 1.96 either way is real.
export function zScore(k1: number, n1: number, k0: number, n0: number): number {
  if (n1 <= 0 || n0 <= 0) return 0;
  const p = (k1 + k0) / (n1 + n0);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n0));
  return se > 0 ? (k1 / n1 - k0 / n0) / se : 0;
}

const pct = (v: number) => `${(v * 100).toFixed(2)}%`;

// F20: keep only if the rate clearly rose and profit per visit did not fall.
export function judge(kind: string, before: WindowStats, after: WindowStats, profitBeforeAds: number | null, breakEvenAcos: number | null): Verdict {
  if (kind === "ADS_LOSING") {
    if (after.clicks < MIN_CLICKS_TO_JUDGE) return { result: "INCONCLUSIVE", text: `Too few clicks to judge (${after.clicks}). Not proven either way.` };
    const acos = after.adSales > 0 ? after.adSpend / after.adSales : null;
    if (acos !== null && breakEvenAcos !== null && acos <= breakEvenAcos) return { result: "WON", text: `Keep. ACoS is ${pct(acos)}, at or below break-even ${pct(breakEvenAcos)}.` };
    const oldAcos = before.adSales > 0 ? before.adSpend / before.adSales : null;
    if (acos !== null && (oldAcos === null || acos < oldAcos)) return { result: "INCONCLUSIVE", text: `ACoS improved to ${pct(acos)} but still loses money. Keep it and lower the bid one more step.` };
    return { result: "LOST", text: "Ads still lose money and are no better. Undo, and fix the product page first." };
  }

  const clicks = kind === "NOT_CLICKED";
  const [k1, n1, k0, n0] = clicks ? [after.clicks, after.impressions, before.clicks, before.impressions] : [after.units, after.visits, before.units, before.visits];
  const name = clicks ? "Click rate" : "Sales rate";
  const minimum = clicks ? MIN_VIEWS_TO_JUDGE : MIN_VISITS_TO_JUDGE;
  if (n1 < minimum || n0 < minimum) return { result: "INCONCLUSIVE", text: `Too few ${clicks ? "ad views" : "visits"} to judge. Not proven either way.` };

  const z = zScore(Math.min(k1, n1), n1, Math.min(k0, n0), n0);
  const moved = `${name} went from ${pct(k0 / n0)} to ${pct(k1 / n1)}`;
  if (z < -1.96) return { result: "LOST", text: `Undo. ${moved}, a real fall.` };
  if (z <= 1.96) return { result: "INCONCLUSIVE", text: `${moved}. This could be chance, so it is not proven.` };
  if (profitBeforeAds !== null && before.visits > 0 && after.visits > 0) {
    const perVisit = (s: WindowStats) => (s.units * profitBeforeAds - s.adSpend) / s.visits;
    if (perVisit(after) < perVisit(before)) return { result: "LOST", text: `Undo. ${moved}, but profit per visit fell.` };
  }
  return { result: "WON", text: `Keep. ${moved}, more than chance.` };
}

// Days 2 to 4: only look for breakage.
export function earlyWarning(before: WindowStats, after: WindowStats): string | null {
  if (after.days < 2 || after.days > 4 || before.days === 0) return null;
  return after.visits / after.days < (before.visits / before.days) / 2
    ? "Visits have more than halved since the change. Check the listing is live and looks right."
    : null;
}

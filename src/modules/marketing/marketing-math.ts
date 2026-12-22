// Pure rules for the Marketing page: idea scores, unit economics and where the ad money goes.
import { MIN_CLICKS_TO_JUDGE } from "../scorecard/scorecard-math";

// Our own starting weights, not a standard. They are shown on the screen.
export const SCORE_WEIGHTS = { demand: 0.35, profit: 0.35, brandFit: 0.15, ease: 0.15 };
export type Scores = { demand: number; profit: number; brandFit: number; ease: number };
export type Economics = { price: number; landedCost: number; fees: number; returnsCost: number; investment: number; monthlyUnits: number };

const r2 = (v: number) => Math.round(v * 100) / 100;

// F37: weighted score out of 5.
export function ideaScore(s: Scores): number {
  return r2(s.demand * SCORE_WEIGHTS.demand + s.profit * SCORE_WEIGHTS.profit + s.brandFit * SCORE_WEIGHTS.brandFit + s.ease * SCORE_WEIGHTS.ease);
}

// F38: what one unit earns, how many units pay the money back and how long that takes.
export function unitEconomics(e: Economics) {
  const perUnit = r2(e.price - e.landedCost - e.fees - e.returnsCost);
  const earns = perUnit > 0 && e.investment > 0;
  return {
    perUnit,
    breakEvenUnits: earns ? Math.ceil(e.investment / perUnit) : null,
    paybackMonths: earns && e.monthlyUnits > 0 ? r2(e.investment / (e.monthlyUnits * perUnit)) : null
  };
}

export type AdProduct = { adSpend: number; adSales: number; clicks: number; breakEvenAcos: number | null };
export type AdAction = "ROOM_TO_GROW" | "CUT" | "TOO_FEW" | "NO_COST";

export function adAction(p: AdProduct): AdAction {
  if (p.clicks < MIN_CLICKS_TO_JUDGE) return "TOO_FEW";
  if (p.breakEvenAcos === null) return "NO_COST";
  return p.adSales > 0 && p.adSpend / p.adSales <= p.breakEvenAcos ? "ROOM_TO_GROW" : "CUT";
}

// F26: what the ads earned before ad cost, divided by what they cost. Under 1 loses money.
// Products without a cost cannot be worked out, so they are left out of both sides.
// With fewer clicks than we need to judge one product, no ratio is given at all.
export function channelReturn(products: AdProduct[]) {
  const known = products.filter((p) => p.breakEvenAcos !== null);
  const spend = known.reduce((a, p) => a + p.adSpend, 0);
  const contribution = known.reduce((a, p) => a + p.adSales * (p.breakEvenAcos as number), 0);
  const clicks = known.reduce((a, p) => a + p.clicks, 0);
  return { spend: r2(spend), contribution: r2(contribution), ratio: spend > 0 && clicks >= MIN_CLICKS_TO_JUDGE ? r2(contribution / spend) : null };
}

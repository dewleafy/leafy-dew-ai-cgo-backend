// Pure rules for "what to do next": the problem, one change, how long to test it and the pass mark.
import { MIN_CLICKS_TO_JUDGE, MIN_VISITS_TO_JUDGE, wilson } from "./scorecard-math";

// These limits are our own starting assumptions, not Amazon rules. They are shown on the screen.
export const ASSUMPTIONS = {
  lowClickRate: 0.003,
  lowSalesRate: 0.03,
  minImpressions: 1000,
  targetSalesRate: 0.02,
  stockDaysNeeded: 14,
  returnRate: 0.1,
  minReturns: 3,
  maxBidStep: 0.3,
  minTestDays: 14,
  maxTestDays: 84,
  // No finished tests yet, so (0 + 1) / (0 + 2).
  chanceOfSuccess: 0.5
};

export type DecideInput = {
  days: number;
  daysWithVisits: number;
  visits: number;
  units: number;
  allUnits: number;
  impressions: number;
  clicks: number;
  adOrders: number;
  adSpend: number;
  adSales: number;
  profitBeforeAds: number | null;
  breakEvenAcos: number | null;
  safeBid: number | null;
  paidPerClick: number | null;
  // Null when the listing's stock is not known.
  stock: number | null;
  shippedUnits: number;
  returnedUnits: number;
  // Win rate of finished changes, by kind.
  winRates?: Record<string, number>;
};

export type Proposal = {
  kind: "STOCK" | "COST" | "PRICE" | "RETURNS" | "NOT_SEEN" | "NOT_CLICKED" | "NOT_BOUGHT" | "ADS_LOSING";
  problem: string;
  evidence: string;
  action: string;
  passMark: string;
  needed: { count: number; unit: "visits" | "ad views" | "clicks" } | null;
  days: number | null;
  cost: string;
  gainPerMonth: number | null;
  expectedValue: number | null;
  formulas: string[];
};

const r2 = (v: number) => Math.round(v * 100) / 100;
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
const rs = (v: number) => `₹${Math.round(v).toLocaleString("en-IN")}`;

// F14: how many visits (or views) are needed on each side to see a change from p0 to p1.
export function visitsNeeded(p0: number, p1: number): number | null {
  if (p1 <= p0 || p0 < 0 || p1 >= 1) return null;
  return Math.ceil((7.84 * (p1 * (1 - p1) + p0 * (1 - p0))) / ((p1 - p0) * (p1 - p0)));
}

function task(kind: Proposal["kind"], problem: string, evidence: string, action: string, passMark: string, formulas: string[] = []): Proposal {
  return { kind, problem, evidence, action, passMark, needed: null, days: null, cost: "No extra ad money", gainPerMonth: null, expectedValue: null, formulas };
}

function pageTest(kind: "NOT_CLICKED" | "NOT_BOUGHT", p0: number, p1: number, perDay: number, gainPerMonth: number, adSpendPerDay: number, chance: number): Omit<Proposal, "problem" | "evidence" | "action"> {
  const unit = kind === "NOT_BOUGHT" ? "visits" as const : "ad views" as const;
  const rateName = kind === "NOT_BOUGHT" ? "sales rate" : "click rate";
  const count = visitsNeeded(p0, p1) as number;
  const rawDays = perDay > 0 ? Math.ceil(count / perDay) : null;
  const days = rawDays === null ? null : Math.min(Math.max(rawDays, ASSUMPTIONS.minTestDays), ASSUMPTIONS.maxTestDays);
  const tooSlow = rawDays === null || rawDays > ASSUMPTIONS.maxTestDays;
  return {
    kind,
    passMark: tooSlow
      ? `Too few ${unit} to prove it within ${ASSUMPTIONS.maxTestDays} days. Make the change, then check the ${rateName} has not fallen.`
      : `${rateName[0].toUpperCase()}${rateName.slice(1)} reaches ${pct(p1)} after ${count.toLocaleString("en-IN")} ${unit}, the change is larger than chance, and profit per visit has not fallen.`,
    needed: { count, unit },
    days,
    cost: adSpendPerDay > 0 && days !== null ? `Making the change yourself is free; ads run as now (about ${rs(adSpendPerDay * days)} over the test)` : "Making the change yourself is free",
    gainPerMonth: r2(gainPerMonth),
    expectedValue: r2(chance * gainPerMonth),
    formulas: ["F14", "F17"]
  };
}

export type ReturnRow = { asin: string | null; amazon_order_id: string | null; quantity: number | null };

// Returned units per product. The same return can be stored more than once, so each order counts
// once per product. Only orders that are also in the shipped count are used, so the rate compares like with like.
export function countReturns(rows: ReturnRow[], shippedOrders: Set<string>): Map<string, number> {
  const perOrder = new Map<string, number>();
  for (const r of rows) {
    if (!r.asin || !r.amazon_order_id) continue;
    const key = `${r.amazon_order_id}|${r.asin}`;
    if (shippedOrders.has(key)) perOrder.set(key, Math.max(perOrder.get(key) ?? 0, r.quantity || 1));
  }
  const totals = new Map<string, number>();
  for (const [key, units] of perOrder) {
    const asin = key.split("|")[1];
    totals.set(asin, (totals.get(asin) ?? 0) + units);
  }
  return totals;
}

// One product's next steps. An empty list means: decide nothing now.
export function decide(i: DecideInput): Proposal[] {
  const a = ASSUMPTIONS;
  const chance = (kind: string) => i.winRates?.[kind] ?? a.chanceOfSuccess;
  const unitsPerDay = i.allUnits / i.days;
  const selling = i.adSpend > 0 || i.allUnits > 0;

  if (i.stock !== null && selling) {
    const stockDays = unitsPerDay > 0 ? i.stock / unitsPerDay : null;
    if (i.stock <= 0 || (stockDays !== null && stockDays < a.stockDaysNeeded)) {
      return [task("STOCK", i.stock <= 0 ? "Out of stock" : "Stock is running out",
        `${i.stock} in stock; ${i.allUnits} sold in ${i.days} days${stockDays === null ? "" : ` (about ${Math.floor(stockDays)} days left)`}`,
        "Restock and stop pushing ads until it arrives.", `At least ${a.stockDaysNeeded} days of stock.`, ["F10"])];
    }
  }
  if (i.profitBeforeAds === null) {
    return selling ? [task("COST", "Product cost missing", "Profit cannot be worked out", "Enter the product and packing cost.", "The profit shows on the scorecard.")] : [];
  }
  if (i.profitBeforeAds <= 0) {
    return [task("PRICE", "Loses money before ads", `${rs(i.profitBeforeAds)} per unit before ads`, "Check the price, fees and costs before spending on ads.", "Profit per unit is above zero.", ["F3"])];
  }

  const out: Proposal[] = [];
  const returnRate = i.shippedUnits > 0 ? i.returnedUnits / i.shippedUnits : 0;
  const perMonth = 30 / i.days;
  const adSpendPerDay = i.adSpend / i.days;
  const clickRate = wilson(Math.min(i.clicks, i.impressions), i.impressions);
  const salesRate = wilson(Math.min(i.units, i.visits), i.visits);
  const salesPerClick = i.clicks > 0 ? Math.min(i.adOrders / i.clicks, 1) : 0;

  if (i.returnedUnits >= a.minReturns && returnRate >= a.returnRate) {
    out.push(task("RETURNS", "Buyers send it back", `${i.returnedUnits} returned of ${i.shippedUnits} shipped (90 days), ${pct(returnRate)}`,
      "Fix packing, listing claims or quality, using the return reasons.", `Return rate below ${pct(a.returnRate)}.`, ["F7"]));
  }
  // Returns are a separate job; the product page can still have its own problem.
  if (clickRate && i.impressions >= a.minImpressions && clickRate.high < a.lowClickRate) {
    const p1 = Math.max(clickRate.rate * 2, a.lowClickRate);
    const extraClicks = (p1 - clickRate.rate) * i.impressions * perMonth;
    const gain = Math.max(extraClicks * (salesPerClick * i.profitBeforeAds - (i.paidPerClick ?? 0)), 0);
    out.push({
      ...pageTest("NOT_CLICKED", clickRate.rate, p1, i.impressions / i.days, gain, adSpendPerDay, chance("NOT_CLICKED")),
      problem: "Seen but not clicked",
      evidence: `${i.clicks} clicks from ${i.impressions.toLocaleString("en-IN")} ad views, ${pct(clickRate.rate)}`,
      action: "Change one thing: the main photo (then title, then price shown)."
    });
  } else if (salesRate && i.visits >= MIN_VISITS_TO_JUDGE && salesRate.high < a.lowSalesRate && i.daysWithVisits > 0) {
    const p1 = Math.max(salesRate.rate * 2, a.targetSalesRate);
    const visitsPerDay = i.visits / i.daysWithVisits;
    out.push({
      ...pageTest("NOT_BOUGHT", salesRate.rate, p1, visitsPerDay, (p1 - salesRate.rate) * visitsPerDay * 30 * i.profitBeforeAds, adSpendPerDay, chance("NOT_BOUGHT")),
      problem: "Visitors do not buy",
      evidence: `${i.units} units from ${i.visits} visits, ${pct(salesRate.rate)}`,
      action: "Change one thing: images (main photo, size and contents), then details, proof, delivery or price."
    });
  } else if (i.impressions < a.minImpressions && i.visits < MIN_VISITS_TO_JUDGE && i.clicks < MIN_CLICKS_TO_JUDGE) {
    out.push(task("NOT_SEEN", "Hardly anyone sees it", `${i.impressions} ad views and ${i.visits} visits in ${i.days} days`,
      "Check title words, search terms and price.", `At least ${MIN_VISITS_TO_JUDGE} visits in ${i.days} days.`));
  }

  const acos = i.adSales > 0 ? i.adSpend / i.adSales : null;
  if (i.breakEvenAcos !== null && i.clicks >= MIN_CLICKS_TO_JUDGE && i.paidPerClick && i.safeBid !== null && i.safeBid < i.paidPerClick && (acos === null || acos > i.breakEvenAcos)) {
    const next = r2(Math.max(i.safeBid, i.paidPerClick * (1 - a.maxBidStep)));
    const loss = Math.max(i.adSpend - i.adSales * i.breakEvenAcos, 0) * perMonth;
    out.push({
      ...task("ADS_LOSING", "Ads cost more than they earn", `${acos === null ? "No ad sales" : `ACoS ${pct(acos)}`} against a break-even of ${pct(i.breakEvenAcos)}`,
        `Lower bids from about ₹${i.paidPerClick} to ₹${next} a click (at most ${a.maxBidStep * 100}% at a time).`,
        `ACoS at or below ${pct(i.breakEvenAcos)} with at least ${MIN_CLICKS_TO_JUDGE} clicks.`, ["F5", "F6", "BID", "F17"]),
      needed: { count: MIN_CLICKS_TO_JUDGE, unit: "clicks" },
      days: Math.max(Math.ceil(MIN_CLICKS_TO_JUDGE / (i.clicks / i.days)), a.minTestDays),
      cost: "No extra money; sales from ads may fall",
      gainPerMonth: r2(loss),
      expectedValue: r2(chance("ADS_LOSING") * loss)
    });
  }
  return out;
}

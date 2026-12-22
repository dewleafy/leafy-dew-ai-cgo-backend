import { RETURN_KEY_COLUMNS, uniqueReturns } from "../returns/unique-returns";
import { supabase } from "../../db/supabase";
import type { MoneyBrandFilter } from "./money.types";
import { brandMatches, getAdRules, type AdRules, DEFAULT_AD_RULES } from "./money.service";

// Sales recovery: for products that are not getting sales, look at every factor we can measure,
// pick a strategy, and say what to check on day 2 / day 4 / day 7 and what to do if it is not working.
// Read only: nothing here changes anything on Amazon.

export type RecoveryCase = "NEW_NO_SALES" | "STOPPED_SELLING" | "SLOWING_DOWN";
export type FactorStatus = "PROBLEM" | "OK" | "UNKNOWN";

export type RecoveryInput = {
  sku: string;
  name: string;
  asin: string | null;
  quantity: number | null;
  price: number | null;
  completeness: number | null;
  errorIssues: number;
  imageCount: number | null;
  ordersLast14: number;
  orders15to60: number;
  ordersEver: number; // within the loaded window (90 days)
  returns60: number;
  orders60: number;
  adImpr7: number;
  adClicks7: number;
  adCost7: number;
  adOrders7: number;
};

export type Factor = { key: string; label: string; status: FactorStatus; note: string };
export type Step = { order: number; action: string; why: string; watch: string };
export type Checkpoint = { day: number; look: string; ifNotWorking: string };
export type RecoveryPlan = {
  sku: string;
  name: string;
  case: RecoveryCase;
  headline: string;
  factors: Factor[];
  steps: Step[];
  checkpoints: Checkpoint[];
};

export function classifyCase(i: RecoveryInput): RecoveryCase | null {
  if (i.ordersEver === 0) return "NEW_NO_SALES";
  const expected14 = (i.orders15to60 * 14) / 46;
  if (i.orders15to60 >= 2 && i.ordersLast14 === 0) return "STOPPED_SELLING";
  if (expected14 >= 2 && i.ordersLast14 <= expected14 * 0.4) return "SLOWING_DOWN";
  return null;
}

export function judgeFactors(i: RecoveryInput): Factor[] {
  const f: Factor[] = [];
  const q = i.quantity ?? 0;
  f.push(q <= 0
    ? { key: "stock", label: "Stock", status: "PROBLEM", note: "Out of stock. Nothing else will help until it is back." }
    : q < 5
      ? { key: "stock", label: "Stock", status: "PROBLEM", note: `Only ${q} left.` }
      : { key: "stock", label: "Stock", status: "OK", note: `${q} in stock.` });

  const weakListing = i.errorIssues > 0 || (i.completeness !== null && i.completeness < 80) || (i.imageCount !== null && i.imageCount < 5);
  const listingBits = [
    i.errorIssues > 0 ? `${i.errorIssues} listing error${i.errorIssues === 1 ? "" : "s"}` : null,
    i.completeness !== null && i.completeness < 80 ? `listing only ${Math.round(i.completeness)}% complete` : null,
    i.imageCount !== null && i.imageCount < 5 ? `only ${i.imageCount} image${i.imageCount === 1 ? "" : "s"}` : null
  ].filter(Boolean);
  f.push(weakListing
    ? { key: "listing", label: "Listing quality", status: "PROBLEM", note: `${listingBits.join(", ")}.` }
    : { key: "listing", label: "Listing quality", status: i.completeness === null ? "UNKNOWN" : "OK", note: i.completeness === null ? "Listing quality not read yet." : "Listing looks complete." });

  if (i.adImpr7 < 100) {
    f.push({ key: "seen", label: "Being seen", status: "PROBLEM", note: i.adCost7 === 0 && i.adImpr7 === 0 ? "No ads running, so it only shows in organic search." : `Only ${i.adImpr7} ad views in 7 days.` });
  } else {
    f.push({ key: "seen", label: "Being seen", status: "OK", note: `${i.adImpr7} ad views in 7 days.` });
  }

  if (i.adImpr7 >= 500) {
    const ctr = (100 * i.adClicks7) / i.adImpr7;
    f.push(ctr < 0.3
      ? { key: "clicked", label: "Getting clicked", status: "PROBLEM", note: `Only ${ctr.toFixed(2)}% of viewers click. Picture, title or price may put people off.` }
      : { key: "clicked", label: "Getting clicked", status: "OK", note: `${ctr.toFixed(2)}% of viewers click.` });
  } else {
    f.push({ key: "clicked", label: "Getting clicked", status: "UNKNOWN", note: "Too few views to judge." });
  }

  if (i.adClicks7 >= 25) {
    f.push(i.adOrders7 === 0
      ? { key: "buys", label: "Buyers after click", status: "PROBLEM", note: `${i.adClicks7} clicks and no orders. Price, reviews or the listing page may not convince.` }
      : { key: "buys", label: "Buyers after click", status: "OK", note: `${i.adOrders7} order${i.adOrders7 === 1 ? "" : "s"} from ${i.adClicks7} clicks.` });
  } else {
    f.push({ key: "buys", label: "Buyers after click", status: "UNKNOWN", note: "Too few clicks to judge." });
  }

  if (i.orders60 >= 5) {
    const rate = i.returns60 / i.orders60;
    f.push(rate >= 0.25
      ? { key: "returns", label: "Returns", status: "PROBLEM", note: `${i.returns60} returns on ${i.orders60} orders in 60 days. Fix the product problem before pushing more visitors.` }
      : { key: "returns", label: "Returns", status: "OK", note: `${i.returns60} returns on ${i.orders60} orders.` });
  } else {
    f.push({ key: "returns", label: "Returns", status: "UNKNOWN", note: "Too few orders to judge." });
  }

  f.push({ key: "market", label: "Price vs competitors and reviews", status: "UNKNOWN", note: "Not measured yet: the app has no competitor price or review data. Check these by hand." });
  return f;
}

export function buildStrategy(i: RecoveryInput, factors: Factor[], rules: AdRules): { steps: Step[]; checkpoints: Checkpoint[] } {
  const bad = new Set(factors.filter((x) => x.status === "PROBLEM").map((x) => x.key));
  const steps: Step[] = [];
  const add = (action: string, why: string, watch: string) => steps.push({ order: steps.length + 1, action, why, watch });

  if (bad.has("stock")) {
    add("Restock first.", "A product that is out of stock or nearly out cannot sell, and ads would be wasted.", "Stock above 5 units.");
  }
  if (bad.has("returns")) {
    add("Find out why buyers return it (see return reasons) and fix that before getting more visitors.", "More visitors on a product that comes back only costs more.", "Return reasons in the Money view.");
  }
  if (bad.has("listing")) {
    add("Fix the listing: errors, missing fields and at least 5 good images.", "A weak listing loses buyers even when people find it.", "Listing complete and no errors.");
  }
  if (bad.has("seen")) {
    add(`Get it seen: run a small ad on it. Stop rule (yours): pause if spend passes Rs ${rules.adLimitOther} with no order.`, "Almost nobody sees it today.", "Ad views per day going up.");
  }
  if (bad.has("clicked")) {
    add("Improve the main picture and the first words of the title.", "People see it but do not click.", "Click rate above 0.3%.");
  }
  if (bad.has("buys")) {
    add("Check the price against similar products and read the listing page as a buyer would.", "People click but do not buy.", "First order from the same number of clicks.");
  }
  if (steps.length === 0) {
    add("Nothing obviously wrong in the data we have. Compare price and reviews with similar products by hand, then run a small ad.", "The factors we can measure look fine, so the cause is probably price or reviews.", "A first order within a few days.");
  }

  const first = steps[0];
  const second = steps[1];
  const checkpoints: Checkpoint[] = [
    { day: 2, look: `Early signal for step 1 (${first.watch}).`, ifNotWorking: second ? `Move to step 2: ${second.action}` : "Change the ad target or raise the daily ad amount a little, but stay inside your stop rule." },
    { day: 4, look: "Any order, or clearly more views and clicks than on day 0.", ifNotWorking: "Change the price or the main picture; do not wait for day 7." },
    { day: 7, look: "At least one order.", ifNotWorking: "Pause the ad, and decide whether to keep selling this product." }
  ];
  return { steps, checkpoints };
}

const CASE_HEADLINE: Record<RecoveryCase, string> = {
  NEW_NO_SALES: "New product with no sales yet",
  STOPPED_SELLING: "Used to sell, now no orders for 14 days",
  SLOWING_DOWN: "Selling much less than before"
};

export function buildRecoveryPlans(inputs: RecoveryInput[], rules: AdRules = DEFAULT_AD_RULES): RecoveryPlan[] {
  const plans: Array<RecoveryPlan & { score: number }> = [];
  for (const i of inputs) {
    const c = classifyCase(i);
    if (!c) continue;
    const factors = judgeFactors(i);
    const { steps, checkpoints } = buildStrategy(i, factors, rules);
    const problems = factors.filter((x) => x.status === "PROBLEM" && x.key !== "stock").length;
    // Products with real buyer interest (past orders, ad clicks) come first; never-sold, thinly stocked items go last.
    const interest = Math.min(i.orders15to60 * 3, 30) + Math.min(i.adClicks7, 30);
    const score = (c === "STOPPED_SELLING" ? 30 : c === "SLOWING_DOWN" ? 20 : 0) + problems * 3 + interest;
    plans.push({ sku: i.sku, name: i.name, case: c, headline: CASE_HEADLINE[c], factors, steps, checkpoints, score });
  }
  plans.sort((a, b) => b.score - a.score);
  return plans.slice(0, 20).map(({ score: _score, ...p }) => p);
}

const DAY = 24 * 60 * 60 * 1000;

export async function loadRecoveryInputs(sellerId: string, brand: MoneyBrandFilter = "BOTH"): Promise<RecoveryInput[]> {
  const now = Date.now();
  const since90 = new Date(now - 90 * DAY).toISOString();
  const since60 = new Date(now - 60 * DAY).toISOString();
  const since7 = new Date(now - 7 * DAY).toISOString().slice(0, 10);

  const [listingsRes, detailsRes, ordersRes, returnsRes, adsRes] = await Promise.all([
    supabase.from("amazon_sp_listings").select("sku, asin, product_name, listing_status, quantity, price").eq("seller_id", sellerId).eq("listing_status", "Active"),
    supabase.from("amazon_listing_details").select("sku, completeness_score, error_issue_count, image_count").eq("seller_id", sellerId),
    supabase.from("amazon_sp_orders").select("amazon_order_id, order_status, purchase_date").eq("seller_id", sellerId).gte("purchase_date", since90).limit(5000),
    supabase.from("amazon_sp_returns").select(RETURN_KEY_COLUMNS).eq("seller_id", sellerId).gte("return_date", since60).limit(5000),
    supabase.from("amazon_ads_advertised_product_daily_metrics").select("advertised_sku, impressions, clicks, cost, orders").eq("seller_id", sellerId).gte("report_date", since7).limit(10000)
  ]);
  if (listingsRes.error || ordersRes.error) throw new Error("Could not load data for sales recovery.");

  const listings = (listingsRes.data ?? []) as Array<{ sku: string; asin: string | null; product_name: string | null; quantity: number | null; price: number | string | null }>;
  const details = new Map(((detailsRes.data ?? []) as Array<{ sku: string; completeness_score: number | null; error_issue_count: number | null; image_count: number | null }>).map((d) => [d.sku, d]));

  const orderDate = new Map<string, number>();
  for (const o of (ordersRes.data ?? []) as Array<{ amazon_order_id: string; order_status: string | null; purchase_date: string | null }>) {
    if (!o.purchase_date || /cancel+ed/i.test(o.order_status ?? "")) continue;
    orderDate.set(o.amazon_order_id, new Date(o.purchase_date).getTime());
  }
  const ids = [...orderDate.keys()];
  const datesBySku = new Map<string, number[]>();
  for (let n = 0; n < ids.length; n += 150) {
    const { data: items, error } = await supabase.from("amazon_sp_order_items").select("sku, amazon_order_id").eq("seller_id", sellerId).in("amazon_order_id", ids.slice(n, n + 150));
    if (error) throw new Error("Could not load order items for sales recovery.");
    for (const it of (items ?? []) as Array<{ sku: string | null; amazon_order_id: string }>) {
      if (!it.sku) continue;
      const list = datesBySku.get(it.sku) ?? [];
      list.push(orderDate.get(it.amazon_order_id) as number);
      datesBySku.set(it.sku, list);
    }
  }
  const returnsBySku = new Map<string, number>();
  for (const r of uniqueReturns((returnsRes.data ?? []) as unknown as Array<{ sku: string | null; quantity: number | null }>)) {
    if (r.sku) returnsBySku.set(r.sku, (returnsBySku.get(r.sku) ?? 0) + (r.quantity ?? 1));
  }
  const adsBySku = new Map<string, { impr: number; clicks: number; cost: number; orders: number }>();
  for (const a of (adsRes.data ?? []) as Array<{ advertised_sku: string | null; impressions: number | null; clicks: number | null; cost: number | string | null; orders: number | null }>) {
    if (!a.advertised_sku) continue;
    const cur = adsBySku.get(a.advertised_sku) ?? { impr: 0, clicks: 0, cost: 0, orders: 0 };
    cur.impr += Number(a.impressions ?? 0);
    cur.clicks += Number(a.clicks ?? 0);
    cur.cost += Number(a.cost ?? 0);
    cur.orders += Number(a.orders ?? 0);
    adsBySku.set(a.advertised_sku, cur);
  }

  const inputs: RecoveryInput[] = [];
  for (const l of listings) {
    const name = l.product_name ?? l.sku;
    if (!brandMatches(brand, l.sku, name)) continue;
    const dates = datesBySku.get(l.sku) ?? [];
    const within = (fromDays: number, toDays: number) => dates.filter((t) => t <= now - fromDays * DAY && t > now - toDays * DAY).length;
    const d = details.get(l.sku);
    const ad = adsBySku.get(l.sku);
    inputs.push({
      sku: l.sku, name, asin: l.asin, quantity: l.quantity, price: l.price === null ? null : Number(l.price),
      completeness: d?.completeness_score ?? null, errorIssues: d?.error_issue_count ?? 0, imageCount: d?.image_count ?? null,
      ordersLast14: within(0, 14), orders15to60: within(14, 60), ordersEver: dates.length,
      returns60: returnsBySku.get(l.sku) ?? 0, orders60: within(0, 60),
      adImpr7: ad?.impr ?? 0, adClicks7: ad?.clicks ?? 0, adCost7: ad?.cost ?? 0, adOrders7: ad?.orders ?? 0
    });
  }
  return inputs;
}

export async function getSalesRecovery(sellerId: string, brand: MoneyBrandFilter = "BOTH"): Promise<{ plans: RecoveryPlan[]; checked: number }> {
  const rules = await getAdRules(sellerId);
  const inputs = await loadRecoveryInputs(sellerId, brand);
  return { plans: buildRecoveryPlans(inputs, rules), checked: inputs.length };
}

import { RETURN_KEY_COLUMNS, uniqueReturns } from "../returns/unique-returns";
import { supabase } from "../../db/supabase";
import { upcomingFestivals } from "../strategy/strategic-layer.rules";
import type { MoneyBrandFilter } from "./money.types";
import { brandMatches, getAdRules, type AdRules, DEFAULT_AD_RULES } from "./money.service";

// Sales recovery: for products that are not getting sales, look at every factor we can measure,
// pick a strategy, and say what to check on day 2 / day 4 / day 7 and what to do if it is not working.
// Read only: nothing here changes anything on Amazon.

export type RecoveryCase = "NEW_NO_SALES" | "STOPPED_SELLING" | "SLOWING_DOWN" | "FADING";

export const MIN_STOCK_TO_START = 2;
export const NEW_PRODUCT_WAIT_DAYS = 3;
const RECENT_DAYS = 3;
const NORMAL_DAYS = 21;
const FALL = 0.4;
// Below this a day, a product is too quiet for a three-day fall to mean anything.
const MIN_NORMAL = { visits: 5, views: 100, clicks: 3 };

export type Signals = { visits: number; views: number; clicks: number };
type Daily = Map<string, number>;

// Average a day over the last three days that have data, against the three weeks before. Days on which
// no product has any figure are a missed download, not a fall, so they are left out.
export function signalChange(mine: Daily, daysWithData: string[], today: string): { recent: number; normal: number } | null {
  const days = [...daysWithData].sort().reverse();
  if (days.length < RECENT_DAYS + 10 || (Date.parse(today) - Date.parse(days[0])) / 86400000 > 5) return null;
  const average = (list: string[]) => list.reduce((a, d) => a + (mine.get(d) ?? 0), 0) / list.length;
  return { recent: average(days.slice(0, RECENT_DAYS)), normal: average(days.slice(RECENT_DAYS, RECENT_DAYS + NORMAL_DAYS)) };
}

export function fadingSignals(recent: Signals | null | undefined, normal: Signals | null | undefined): string[] {
  if (!recent || !normal) return [];
  const names = { visits: "page visits", views: "ad views", clicks: "ad clicks" } as const;
  return (["visits", "views", "clicks"] as const)
    .filter((k) => normal[k] >= MIN_NORMAL[k] && recent[k] < normal[k] * FALL)
    .map((k) => `${names[k]} ${Math.round(recent[k])} a day, usually ${Math.round(normal[k])}`);
}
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
  // Days since Amazon listed it; null when not known.
  ageDays?: number | null;
  recent?: Signals | null;
  normal?: Signals | null;
  buyBox?: number | null;
  competitorAsins?: string[];
  adPausedOn?: string | null;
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
  if (i.ordersEver === 0) return (i.ageDays ?? NEW_PRODUCT_WAIT_DAYS) >= NEW_PRODUCT_WAIT_DAYS ? "NEW_NO_SALES" : null;
  const expected14 = (i.orders15to60 * 14) / 46;
  if (i.orders15to60 >= 2 && i.ordersLast14 === 0) return "STOPPED_SELLING";
  if (expected14 >= 2 && i.ordersLast14 <= expected14 * 0.4) return "SLOWING_DOWN";
  // Early warning, days before the sales figures show it.
  if (fadingSignals(i.recent, i.normal).length) return "FADING";
  return null;
}

export function judgeFactors(i: RecoveryInput): Factor[] {
  const f: Factor[] = [];
  const q = i.quantity ?? 0;
  f.push(q <= 0
    ? { key: "stock", label: "Stock", status: "PROBLEM", note: "Out of stock. Nothing else will help until it is back." }
    : q < MIN_STOCK_TO_START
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

  const fading = fadingSignals(i.recent, i.normal);
  if (fading.length) f.push({ key: "fading", label: "Falling in the last 3 days", status: "PROBLEM", note: `${fading.join("; ")}.` });

  if (i.buyBox !== null && i.buyBox !== undefined) {
    f.push(i.buyBox < 80
      ? { key: "buybox", label: "Buy Box", status: "PROBLEM", note: `You had the Buy Box only ${Math.round(i.buyBox)}% of the time this week. Another seller, price or stock is the usual reason.` }
      : { key: "buybox", label: "Buy Box", status: "OK", note: `You had the Buy Box ${Math.round(i.buyBox)}% of the time this week.` });
  }
  if (i.adPausedOn) f.push({ key: "adpause", label: "Ad paused", status: "PROBLEM", note: `The app paused its ad on ${i.adPausedOn}. Fewer ad views since then are expected.` });
  const festival = upcomingFestivals(new Date()).find((x) => x.inPrepWindow);
  if (festival) f.push({ key: "festival", label: "Festival", status: "OK", note: festival.advice });

  const links = (i.competitorAsins ?? []).slice(0, 3).map((a) => `amazon.in/dp/${a}`);
  f.push({ key: "market", label: "Price vs competitors and reviews", status: "UNKNOWN", note: links.length ? `The app cannot read their price or reviews. Open and compare: ${links.join(", ")}` : "No competitor saved for this product. Add one in its product passport, or compare by hand." });
  return f;
}

export function buildStrategy(i: RecoveryInput, factors: Factor[], rules: AdRules): { steps: Step[]; checkpoints: Checkpoint[] } {
  const bad = new Set(factors.filter((x) => x.status === "PROBLEM").map((x) => x.key));
  const steps: Step[] = [];
  const add = (action: string, why: string, watch: string) => steps.push({ order: steps.length + 1, action, why, watch });

  if (bad.has("stock")) {
    add("Restock first.", "A product that is out of stock or nearly out cannot sell, and ads would be wasted.", `Stock of ${MIN_STOCK_TO_START} or more.`);
  }
  if (bad.has("buybox")) {
    add("Check who else is selling it and your price, then win the Buy Box back.", "Without the Buy Box your offer is hardly shown and ads cannot run well.", "Buy Box above 80%.");
  }
  if (bad.has("adpause")) {
    add("Check whether sales fell after the ad was paused. If they did, undo the pause under Today > Automatic ad care.", "The pause cut the views.", "Visits back to normal.");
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
  SLOWING_DOWN: "Selling much less than before",
  FADING: "Views or visits fell in the last 3 days"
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
    const score = (c === "FADING" ? 40 : c === "STOPPED_SELLING" ? 30 : c === "SLOWING_DOWN" ? 20 : 0) + problems * 3 + interest;
    plans.push({ sku: i.sku, name: i.name, case: c, headline: CASE_HEADLINE[c], factors, steps, checkpoints, score });
  }
  plans.sort((a, b) => b.score - a.score);
  return plans.slice(0, 20).map(({ score: _score, ...p }) => p);
}

const DAY = 24 * 60 * 60 * 1000;

async function allRows<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error("Could not load data for sales recovery.");
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

const indiaDay = (t: number) => new Date(t + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

export async function loadRecoveryInputs(sellerId: string, brand: MoneyBrandFilter = "BOTH"): Promise<RecoveryInput[]> {
  const now = Date.now();
  const since90 = new Date(now - 90 * DAY).toISOString();
  const since60 = new Date(now - 60 * DAY).toISOString();
  const since7 = indiaDay(now - 7 * DAY);
  const since35 = indiaDay(now - 35 * DAY);

  type AdRow = { advertised_sku: string | null; report_date: string; impressions: number | null; clicks: number | null; cost: number | string | null; orders: number | null };
  type TrafficRow = { snapshot_date: string; child_asin: string | null; sessions: number | null; buy_box_percentage: number | string | null };
  const [listingsRes, detailsRes, ordersRes, returnsRes, adRows, trafficRows, passportsRes, careRes] = await Promise.all([
    supabase.from("amazon_sp_listings").select("sku, asin, product_name, listing_status, quantity, price, opened:raw_payload->>open-date").eq("seller_id", sellerId).eq("listing_status", "Active"),
    supabase.from("amazon_listing_details").select("sku, completeness_score, error_issue_count, image_count").eq("seller_id", sellerId),
    supabase.from("amazon_sp_orders").select("amazon_order_id, order_status, purchase_date").eq("seller_id", sellerId).gte("purchase_date", since90).limit(5000),
    supabase.from("amazon_sp_returns").select(RETURN_KEY_COLUMNS).eq("seller_id", sellerId).gte("return_date", since60).limit(5000),
    allRows<AdRow>((a, b) => supabase.from("amazon_ads_advertised_product_daily_metrics").select("advertised_sku, report_date, impressions, clicks, cost, orders").eq("seller_id", sellerId).gte("report_date", since35).order("id").range(a, b)),
    allRows<TrafficRow>((a, b) => supabase.from("amazon_sp_sales_traffic").select("snapshot_date, child_asin, sessions, buy_box_percentage").eq("seller_id", sellerId).gte("snapshot_date", since35).order("id").range(a, b)),
    supabase.from("product_passports").select("sku, competitor_asins").eq("seller_id", sellerId),
    supabase.from("experiment_events").select("created_at, event_type, metadata").eq("seller_id", sellerId).eq("metadata->>kind", "PAUSE_AD").eq("event_type", "CHANGED").gte("created_at", new Date(now - 14 * DAY).toISOString())
  ]);
  if (listingsRes.error || ordersRes.error) throw new Error("Could not load data for sales recovery.");

  const visits = new Map<string, Daily>();
  const views = new Map<string, Daily>();
  const clicks = new Map<string, Daily>();
  const visitDays = new Set<string>();
  const adDays = new Set<string>();
  const addTo = (map: Map<string, Daily>, key: string, day: string, value: number) => {
    const d = map.get(key) ?? new Map<string, number>();
    d.set(day, (d.get(day) ?? 0) + value);
    map.set(key, d);
  };
  const buyBox = new Map<string, { sum: number; weight: number }>();
  for (const t of trafficRows) {
    const sessions = Number(t.sessions ?? 0);
    if (!t.child_asin || sessions <= 0) continue;
    visitDays.add(t.snapshot_date);
    addTo(visits, t.child_asin, t.snapshot_date, sessions);
    if (t.snapshot_date >= since7 && t.buy_box_percentage !== null) {
      const cur = buyBox.get(t.child_asin) ?? { sum: 0, weight: 0 };
      cur.sum += Number(t.buy_box_percentage) * sessions; cur.weight += sessions;
      buyBox.set(t.child_asin, cur);
    }
  }
  for (const a of adRows) {
    if (!a.advertised_sku) continue;
    adDays.add(a.report_date);
    addTo(views, a.advertised_sku, a.report_date, Number(a.impressions ?? 0));
    addTo(clicks, a.advertised_sku, a.report_date, Number(a.clicks ?? 0));
  }
  const competitors = new Map(((passportsRes.data ?? []) as Array<{ sku: string | null; competitor_asins: unknown }>).flatMap((p) => (p.sku && Array.isArray(p.competitor_asins) ? [[p.sku, p.competitor_asins.map(String).filter((x) => /^B0[A-Z0-9]{8}$/i.test(x))] as [string, string[]]] : [])));
  const paused = new Map(((careRes.data ?? []) as Array<{ created_at: string; metadata: { sku?: string } }>).flatMap((e) => (e.metadata?.sku ? [[e.metadata.sku, indiaDay(Date.parse(e.created_at))] as [string, string]] : [])));
  const today = indiaDay(now);
  const visitList = [...visitDays];
  const adList = [...adDays];

  const listings = (listingsRes.data ?? []) as unknown as Array<{ sku: string; asin: string | null; product_name: string | null; quantity: number | null; price: number | string | null; opened: string | null }>;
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
  for (const a of adRows) {
    if (!a.advertised_sku || a.report_date < since7) continue;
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
    const none: Daily = new Map();
    const v = signalChange((l.asin ? visits.get(l.asin) : undefined) ?? none, visitList, today);
    const w = signalChange(views.get(l.sku) ?? none, adList, today);
    const c = signalChange(clicks.get(l.sku) ?? none, adList, today);
    const side = (k: "recent" | "normal"): Signals => ({ visits: v?.[k] ?? 0, views: w?.[k] ?? 0, clicks: c?.[k] ?? 0 });
    const opened = l.opened ? Date.parse(l.opened.slice(0, 10)) : NaN;
    const box = l.asin ? buyBox.get(l.asin) : undefined;
    inputs.push({
      ageDays: Number.isNaN(opened) ? null : Math.floor((now - opened) / DAY),
      recent: side("recent"), normal: side("normal"),
      buyBox: box && box.weight > 0 ? box.sum / box.weight : null,
      competitorAsins: competitors.get(l.sku) ?? [], adPausedOn: paused.get(l.sku) ?? null,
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

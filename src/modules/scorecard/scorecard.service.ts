import { supabase } from "../../db/supabase";
import { FORMULA_REGISTRY } from "../formulas/formula-registry";
import { getOrderEconomics } from "../order-economics/order-economics.service";
import { netRevenueExGst } from "../order-economics/order-profit";
import { listProductEconomics } from "../product-economics/product-economics.service";
import { adAllowance, SELLING_WINDOW_DAYS, breakEven, MIN_CLICKS_TO_JUDGE, MIN_SETTLED_UNITS, MIN_VISITS_TO_JUDGE, Rate, ratio, safeBid, wilson } from "./scorecard-math";

// Profit per unit is learned from settled orders over this many days.
const PROFIT_WINDOW_DAYS = 90;

export type ScorecardProduct = {
  asin: string;
  sku: string | null;
  productName: string | null;
  visits: number;
  units: number;
  // Every unit sold in the window, including days with no visit count.
  allUnits: number;
  salesRate: Rate | null;
  impressions: number;
  clicks: number;
  adOrders: number;
  clickRate: Rate | null;
  adSpend: number;
  adSales: number;
  allSales: number;
  acos: number | null;
  roas: number | null;
  tacos: number | null;
  profitBeforeAds: number | null;
  price: number | null;
  profitBasis: "SETTLED" | "ESTIMATE" | "NO_COST";
  settledUnits: number;
  breakEvenAcos: number | null;
  breakEvenRoas: number | null;
  safeBid: { bid: number; low: number; high: number } | null;
  // Margin rule: most to spend on ads for one order. Null when the cost is not known.
  adLimit: number | null;
  adStage: "SELLING" | "NEW" | null;
  paidPerClick: number | null;
  verdict: "NEEDS_COST" | "LOSES_BEFORE_ADS" | "ADS_LOSING" | "NOT_BUYING" | "TOO_FEW" | "OK";
  nextStep: string;
};

const num = (v: unknown): number => Number(v) || 0;
const r2 = (v: number) => Math.round(v * 100) / 100;
const isoDay = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);

// The database returns at most 1000 rows at a time.
async function readAll<T>(table: string, columns: string, sellerId: string, dateColumn: string, since: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .eq("seller_id", sellerId)
      .gte(dateColumn, since)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as T[]));
    if ((data ?? []).length < 1000) return rows;
  }
}

type TrafficRow = { snapshot_date: string; child_asin: string | null; sku: string | null; sessions: number | null; units_ordered: number | null; ordered_sales: number | null };
type AdRow = { advertised_asin: string | null; advertised_sku: string | null; impressions: number | null; clicks: number | null; cost: number | null; sales: number | null; orders: number | null };

export async function getScorecard(sellerId: string, daysInput = 30) {
  const days = Math.min(Math.max(Math.floor(daysInput) || 30, 7), 90);
  const since = isoDay(days);

  const [traffic, ads, orders, economics] = await Promise.all([
    readAll<TrafficRow>("amazon_sp_sales_traffic", "snapshot_date, child_asin, sku, sessions, units_ordered, ordered_sales", sellerId, "snapshot_date", since),
    readAll<AdRow>("amazon_ads_advertised_product_daily_metrics", "advertised_asin, advertised_sku, impressions, clicks, cost, sales, orders", sellerId, "report_date", since),
    getOrderEconomics({ sellerId, startDate: isoDay(PROFIT_WINDOW_DAYS), endDate: isoDay(0) }),
    listProductEconomics(sellerId)
  ]);

  // Sales arrive before visit counts, so a day with no visits is left out of the sales rate.
  const daysWithVisits = new Set(traffic.filter((r) => num(r.sessions) > 0).map((r) => r.snapshot_date));

  type Bucket = { sku: string | null; name: string | null; visits: number; units: number; allUnits: number; allSales: number; impressions: number; clicks: number; adOrders: number; spend: number; adSales: number; settledUnits: number; settledProfit: number; paidUnits: number; paidRevenue: number; recentUnits: number };
  const buckets = new Map<string, Bucket>();
  const bucket = (asin: string): Bucket => {
    let b = buckets.get(asin);
    if (!b) {
      b = { sku: null, name: null, visits: 0, units: 0, allUnits: 0, allSales: 0, impressions: 0, clicks: 0, adOrders: 0, spend: 0, adSales: 0, settledUnits: 0, settledProfit: 0, paidUnits: 0, paidRevenue: 0, recentUnits: 0 };
      buckets.set(asin, b);
    }
    return b;
  };

  for (const r of traffic) {
    if (!r.child_asin) continue;
    const b = bucket(r.child_asin);
    b.sku = r.sku ?? b.sku;
    b.allSales += num(r.ordered_sales);
    b.allUnits += num(r.units_ordered);
    if (r.snapshot_date >= isoDay(SELLING_WINDOW_DAYS)) b.recentUnits += num(r.units_ordered);
    if (daysWithVisits.has(r.snapshot_date)) {
      b.visits += num(r.sessions);
      b.units += num(r.units_ordered);
    }
  }
  for (const r of ads) {
    if (!r.advertised_asin) continue;
    const b = bucket(r.advertised_asin);
    b.sku = b.sku ?? r.advertised_sku;
    b.impressions += num(r.impressions);
    b.clicks += num(r.clicks);
    b.adOrders += num(r.orders);
    b.spend += num(r.cost);
    b.adSales += num(r.sales);
  }
  for (const order of orders.orders) {
    for (const line of order.lines) {
      // Only products with traffic or ads in the window are listed.
      const b = line.asin ? buckets.get(line.asin) : undefined;
      if (!b) continue;
      b.name = b.name ?? line.productName;
      b.sku = b.sku ?? line.sku;
      if (order.profitBasis !== "ACTUAL" || line.nonAdCostTotal === null) continue;
      b.settledUnits += line.quantityOrdered;
      b.settledProfit += line.itemRevenue - line.nonAdCostTotal;
      if (line.itemRevenue > 0) {
        b.paidUnits += line.quantityOrdered;
        b.paidRevenue += line.itemRevenue;
      }
    }
  }

  const products: ScorecardProduct[] = [];
  for (const [asin, b] of buckets) {
    const eco = economics.find((e) => e.sku && e.sku === b.sku) ?? economics.find((e) => e.asin === asin);
    let profitBeforeAds: number | null = null;
    let price: number | null = null;
    let profitBasis: ScorecardProduct["profitBasis"] = "NO_COST";
    if (b.settledUnits >= MIN_SETTLED_UNITS && b.paidUnits > 0) {
      profitBeforeAds = r2(b.settledProfit / b.settledUnits);
      price = r2(b.paidRevenue / b.paidUnits);
      profitBasis = "SETTLED";
    } else if (eco && eco.landedCost > 0 && eco.sellingPrice > 0) {
      price = eco.sellingPrice;
      profitBeforeAds = r2(netRevenueExGst(eco.sellingPrice, 0) - (eco.nonAdCost - eco.gstOnAmazonFees) - eco.packagingCost);
      profitBasis = "ESTIMATE";
    }

    const even = profitBeforeAds !== null && price !== null ? breakEven(profitBeforeAds, price) : null;
    const acos = ratio(b.spend, b.adSales);
    const salesRate = wilson(Math.min(b.units, b.visits), b.visits);
    const allowance = profitBeforeAds !== null && price !== null
      ? adAllowance({ profitBeforeAds, productCost: eco?.landedCost ?? 0, price, unitsInWindow: b.recentUnits })
      : null;
    // The safe bid follows the margin rule; break-even is only used when the cost is unknown.
    const bid = profitBeforeAds !== null ? safeBid(Math.min(b.adOrders, b.clicks), b.clicks, allowance?.limit ?? profitBeforeAds) : null;
    const paid = ratio(b.spend, b.clicks);
    // Ads that spent without any ad sale are losing too, once there are enough clicks to judge.
    const adsLosing = even !== null && b.clicks >= MIN_CLICKS_TO_JUDGE && b.spend > 0 && (acos === null || acos > even.acos);

    let verdict: ScorecardProduct["verdict"] = "OK";
    let nextStep = "No change needed now.";
    // Cost is only urgent for a product that sells or is being advertised.
    if (profitBeforeAds === null && (b.spend > 0 || b.allSales > 0)) {
      verdict = "NEEDS_COST";
      nextStep = "Add the product cost.";
    } else if (profitBeforeAds !== null && profitBeforeAds <= 0) {
      verdict = "LOSES_BEFORE_ADS";
      nextStep = "Check price and costs before spending on ads.";
    } else if (adsLosing) {
      verdict = "ADS_LOSING";
      nextStep = bid && bid.bid > 0 ? `Lower bids towards ₹${bid.bid} a click.` : "Ads bring no sale here. Fix the product page before buying more clicks.";
    } else if (b.visits >= MIN_VISITS_TO_JUDGE && salesRate && salesRate.high < 0.03) {
      verdict = "NOT_BUYING";
      nextStep = "Visitors see it but do not buy: improve images, details and price.";
    } else if (b.visits < MIN_VISITS_TO_JUDGE && b.clicks < MIN_CLICKS_TO_JUDGE) {
      verdict = "TOO_FEW";
      nextStep = "Too few visits to judge.";
    }

    products.push({
      asin, sku: b.sku, productName: b.name ?? eco?.productName ?? null,
      visits: b.visits, units: b.units, allUnits: b.allUnits, salesRate,
      impressions: b.impressions, clicks: b.clicks, adOrders: b.adOrders, clickRate: wilson(Math.min(b.clicks, b.impressions), b.impressions),
      adSpend: r2(b.spend), adSales: r2(b.adSales), allSales: r2(b.allSales),
      acos, roas: ratio(b.adSales, b.spend), tacos: ratio(b.spend, b.allSales),
      profitBeforeAds, price, profitBasis, settledUnits: b.settledUnits,
      breakEvenAcos: even?.acos ?? null, breakEvenRoas: even?.roas ?? null,
      adLimit: allowance?.limit ?? null, adStage: allowance?.stage ?? null,
      safeBid: bid, paidPerClick: paid === null ? null : r2(paid), verdict, nextStep
    });
  }
  products.sort((a, b) => b.adSpend - a.adSpend || b.visits - a.visits);

  // Today's summary. The India day, because that is the seller's day.
  const indiaDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const yesterday = indiaDay(new Date(Date.now() - 86400000));
  const yesterdayOrders = orders.orders.filter((o) => o.purchaseDate && indiaDay(new Date(o.purchaseDate)) === yesterday);

  return {
    days,
    daysWithVisits: daysWithVisits.size,
    lastVisitDay: [...daysWithVisits].sort().pop() ?? null,
    summary: {
      yesterday,
      orders: yesterdayOrders.filter((o) => !o.isCancelled).length,
      sales: r2(yesterdayOrders.filter((o) => !o.isCancelled).reduce((a, o) => a + o.orderRevenue, 0)),
      profit: r2(yesterdayOrders.reduce((a, o) => a + (o.orderEstimatedProfit ?? 0), 0)),
      ordersWithoutCost: yesterdayOrders.filter((o) => !o.isCancelled && o.orderEstimatedProfit === null).length,
      adsLosing: products.filter((p) => p.verdict === "ADS_LOSING").length,
      needsCost: products.filter((p) => p.verdict === "NEEDS_COST").length,
      notBuying: products.filter((p) => p.verdict === "NOT_BUYING").length
    },
    limits: { visits: MIN_VISITS_TO_JUDGE, clicks: MIN_CLICKS_TO_JUDGE, settledUnits: MIN_SETTLED_UNITS, profitWindowDays: PROFIT_WINDOW_DAYS },
    formulas: FORMULA_REGISTRY,
    products
  };
}

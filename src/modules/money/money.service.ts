import { RETURN_KEY_COLUMNS, StoredReturn, uniqueReturns } from "../returns/unique-returns";
import { supabase } from "../../db/supabase";
import { isFeeGstLine } from "../order-economics/order-profit";
import { ensureActionLedgerAction } from "../action-ledger/action-ledger.service";
import { MoneyBrandFilter, MoneyProductRow, MoneyRupeeSplit, MoneySummaryResponse, MoneyTotals } from "./money.types";

// Money view (slice 2): real profit from Amazon's own settlement lines plus the product and
// packaging cost the owner entered. Read only: it never writes anything and never touches Amazon.
//
// What counts as income or cost (same convention as the profit calculator):
// - Counted: product price (Principal), promo rebates, closing fee, refund commission, Easy Ship charge,
//   postage and cancellation charges, all without GST.
// - Not counted: GST of any kind (on the sale or on Amazon fees, both claimed or passed on) and TCS. They pass through the account
//   (TCS is reclaimed later), so they are not profit or loss. They do appear in "cash movement".
// - Ad spend is counted on the day it was spent, from Amazon Ads' daily reports (the invoice lines in the
//   settlement arrive weeks later). If there are no ad reports for the window, the settlement's
//   "Cost of Advertising" lines are used instead.

const DEFAULT_WINDOW_DAYS = 30;

type SettlementLine = {
  amazon_order_id: string | null;
  transaction_type: string | null;
  amount_type: string | null;
  amount_description: string | null;
  amount: number | string | null;
  sku: string | null;
  quantity_purchased: number | string | null;
  posted_date: string | null;
};

type CostRow = {
  sku: string | null;
  product_name: string | null;
  landed_cost: number | string | null;
  packaging_cost: number | string | null;
  repackaging_cost: number | string | null;
};

const CAVEATS = [
  "Numbers come from Amazon's settlement lines. An order that was sold in this window but is settled later does not show yet, and a refund that is paid out after the window is not counted here.",
  "GST is not part of profit: GST collected from buyers, GST on Amazon fees (claimed back) and TCS are all left out.",
  "A returned unit is counted as back in stock: only the repackaging cost (Rs 10 unless set otherwise) is lost. Damaged returns that Amazon repays through a SAFE-T claim are not tracked yet.",
  "Ad spend is counted on the day it was spent, from your Amazon Ads reports. Per-product ad spend only covers ads Amazon tags to a product, so product ads can add up to a little less than the account total.",
  "A product with no product cost shows \"Needs cost\" instead of a guessed profit."
];

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function num(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function dateKey(iso: string | null): string | null {
  return iso ? iso.slice(0, 10) : null;
}

export function brandOf(sku: string, productName: string | null): "Leafy Dew" | "Ziro Kart" {
  const text = `${sku} ${productName ?? ""}`.toLowerCase();
  return text.includes("ziro") ? "Ziro Kart" : "Leafy Dew";
}

export function brandMatches(brand: MoneyBrandFilter, sku: string | null, name: string | null): boolean {
  if (brand === "BOTH") return true;
  const b = brandOf(sku ?? "", name);
  return brand === "ZIRO_KART" ? b === "Ziro Kart" : b === "Leafy Dew";
}

async function loadSkuNames(sellerId: string): Promise<Map<string, string>> {
  const { data } = await supabase.from("amazon_sp_listings").select("sku, product_name").eq("seller_id", sellerId);
  return new Map((data ?? []).map((n: { sku: string; product_name: string | null }) => [n.sku, n.product_name ?? n.sku]));
}

export type AdData = { total: number; bySku: Map<string, number> };

// Ad spend by day: the three Amazon Ads daily tables overlap and some lag behind, so for each day the
// highest of the three is used (never summed). Per-product spend comes from the advertised-product report.
async function loadAdData(sellerId: string, startDate: string, endDate: string): Promise<AdData | null> {
  const tables = ["amazon_ads_campaign_daily_metrics", "amazon_ads_advertised_product_daily_metrics", "amazon_ads_search_term_daily_metrics"];
  const perDay = new Map<string, number>();
  const bySku = new Map<string, number>();
  let anyRows = false;
  for (const table of tables) {
    const days = new Map<string, number>();
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const columns = table === "amazon_ads_advertised_product_daily_metrics" ? "report_date, cost, advertised_sku" : "report_date, cost";
      const { data, error } = await supabase.from(table).select(columns).eq("seller_id", sellerId).gte("report_date", startDate).lte("report_date", endDate).range(from, from + pageSize - 1);
      if (error) throw new Error("Could not load ad spend.");
      const page = (data ?? []) as unknown as Array<{ report_date: string; cost: number | string | null; advertised_sku?: string | null }>;
      for (const r of page) {
        anyRows = true;
        const key = String(r.report_date).slice(0, 10);
        days.set(key, (days.get(key) ?? 0) + num(r.cost));
        if (table === "amazon_ads_advertised_product_daily_metrics" && r.advertised_sku) bySku.set(r.advertised_sku, (bySku.get(r.advertised_sku) ?? 0) + num(r.cost));
      }
      if (page.length < pageSize) break;
    }
    for (const [day, cost] of days) perDay.set(day, Math.max(perDay.get(day) ?? 0, cost));
  }
  if (!anyRows) return null;
  return { total: [...perDay.values()].reduce((a, b) => a + b, 0), bySku };
}

function isShippingDescription(description: string): boolean {
  const d = description.toLowerCase();
  return d.includes("easy ship") || d.includes("postage");
}

async function loadAllLines(sellerId: string, startDate: string, endDate: string): Promise<SettlementLine[]> {
  const rows: SettlementLine[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("amazon_sp_settlements")
      .select("amazon_order_id, transaction_type, amount_type, amount_description, amount, sku, quantity_purchased, posted_date")
      .eq("seller_id", sellerId)
      .gte("posted_date", `${startDate}T00:00:00.000Z`)
      .lte("posted_date", `${endDate}T23:59:59.999Z`)
      .order("posted_date", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error("Could not load settlement lines.");
    const page = (data ?? []) as SettlementLine[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

async function loadDataRange(sellerId: string): Promise<{ earliest: string | null; latest: string | null }> {
  const [first, last] = await Promise.all([
    supabase.from("amazon_sp_settlements").select("posted_date").eq("seller_id", sellerId).not("posted_date", "is", null).order("posted_date", { ascending: true }).limit(1),
    supabase.from("amazon_sp_settlements").select("posted_date").eq("seller_id", sellerId).not("posted_date", "is", null).order("posted_date", { ascending: false }).limit(1)
  ]);
  if (first.error || last.error) throw new Error("Could not read the settlement date range.");
  const earliest = dateKey((first.data?.[0] as { posted_date: string } | undefined)?.posted_date ?? null);
  const latest = dateKey((last.data?.[0] as { posted_date: string } | undefined)?.posted_date ?? null);
  return { earliest, latest };
}

async function loadCosts(sellerId: string): Promise<Map<string, { name: string | null; cost: number; packaging: number; repack: number }>> {
  const { data, error } = await supabase
    .from("amazon_product_economics")
    .select("sku, product_name, landed_cost, packaging_cost, repackaging_cost")
    .eq("seller_id", sellerId)
    .not("sku", "is", null);
  if (error) throw new Error("Could not load product costs.");
  const map = new Map<string, { name: string | null; cost: number; packaging: number; repack: number }>();
  for (const row of (data ?? []) as CostRow[]) {
    if (!row.sku) continue;
    const cost = num(row.landed_cost);
    if (cost <= 0) continue; // no real product cost entered yet
    map.set(row.sku, { name: row.product_name, cost, packaging: num(row.packaging_cost), repack: row.repackaging_cost === null ? 10 : num(row.repackaging_cost) });
  }
  return map;
}

async function loadListingNames(sellerId: string): Promise<Map<string, string>> {
  const { data } = await supabase.from("amazon_sp_listings").select("sku, product_name").eq("seller_id", sellerId);
  const map = new Map<string, string>();
  for (const row of (data ?? []) as Array<{ sku: string | null; product_name: string | null }>) {
    if (row.sku && row.product_name) map.set(row.sku, row.product_name);
  }
  return map;
}

type ProductAcc = {
  sku: string;
  orderIds: Set<string>;
  unitsSold: number;
  unitsReturned: number;
  revenue: number;
  fees: number;
  shipping: number;
  closingAndCommission: number;
};

function accountLabel(description: string): string {
  const d = description.toLowerCase();
  if (d.includes("cancellation")) return "Order cancellation charges (without GST)";
  if (d.includes("debt adjustment")) return "Debt adjustment";
  if (d.includes("fee adjustment")) return "Fee adjustment";
  return description || "Other account charges";
}

export function buildMoneySummaryFromLines(input: {
  lines: SettlementLine[];
  costs: Map<string, { name: string | null; cost: number; packaging: number; repack: number }>;
  names: Map<string, string>;
  brand: MoneyBrandFilter;
  window: { startDate: string; endDate: string };
  available: { earliest: string | null; latest: string | null };
  today: string;
  ads?: AdData | null;
}): MoneySummaryResponse {
  const { lines, costs, names, brand } = input;

  // 1) Which SKUs belong to which order (fee lines such as the Easy Ship charge carry no SKU).
  const orderSkus = new Map<string, Map<string, number>>(); // order -> sku -> principal (for splitting fees)
  for (const l of lines) {
    if (!l.amazon_order_id || !l.sku) continue;
    if (l.amount_type === "ItemPrice" && l.amount_description === "Principal") {
      const bySku = orderSkus.get(l.amazon_order_id) ?? new Map<string, number>();
      bySku.set(l.sku, (bySku.get(l.sku) ?? 0) + Math.abs(num(l.amount)));
      orderSkus.set(l.amazon_order_id, bySku);
    }
  }

  const products = new Map<string, ProductAcc>();
  const acc = (sku: string): ProductAcc => {
    let p = products.get(sku);
    if (!p) {
      p = { sku, orderIds: new Set(), unitsSold: 0, unitsReturned: 0, revenue: 0, fees: 0, shipping: 0, closingAndCommission: 0 };
      products.set(sku, p);
    }
    return p;
  };

  let cashMovement = 0;
  let adSpend = 0;
  let accountAdjustments = 0;
  const accountItems = new Map<string, number>();

  for (const l of lines) {
    const amount = num(l.amount);
    cashMovement += amount;
    const type = l.transaction_type ?? "";
    const amountType = l.amount_type ?? "";
    const description = l.amount_description ?? "";

    // The invoice line includes 18% GST, which is claimed back, so only the ad charge is a cost.
    if (amountType === "Cost of Advertising") { adSpend += -amount / 1.18; continue; }
    if (description === "Payable to Amazon") continue; // a transfer, not profit or loss
    if (amountType === "ItemTCS" || description === "Product Tax" || description === "Product tax discount") continue;
    if (isFeeGstLine(description)) continue; // claimed back, so neither a cost nor profit

    // Which product does this line belong to?
    let targets: Array<[string, number]> = [];
    if (l.sku) {
      targets = [[l.sku, 1]];
    } else if (l.amazon_order_id && orderSkus.has(l.amazon_order_id)) {
      const bySku = orderSkus.get(l.amazon_order_id)!;
      const total = [...bySku.values()].reduce((a, b) => a + b, 0) || 1;
      targets = [...bySku.entries()].map(([sku, principal]) => [sku, principal / total]);
    }
    if (targets.length === 0) {
      accountAdjustments += amount;
      const label = accountLabel(description);
      accountItems.set(label, (accountItems.get(label) ?? 0) + -amount);
      continue;
    }

    for (const [sku, share] of targets) {
      const p = acc(sku);
      const part = amount * share;
      if (l.amazon_order_id) p.orderIds.add(l.amazon_order_id);
      if (amountType === "ItemPrice" && description === "Principal") {
        p.revenue += part;
        const qty = num(l.quantity_purchased) || 1;
        if (type === "Refund") p.unitsReturned += qty * share;
        else p.unitsSold += qty * share;
      } else if (amountType === "Promotion") {
        p.revenue += part;
      } else {
        p.fees += -part;
        if (isShippingDescription(description)) p.shipping += -part;
        else p.closingAndCommission += -part;
      }
    }
  }

  // 2) Per product rows.
  const rows: MoneyProductRow[] = [];
  let revenueWithoutCost = 0;
  for (const p of products.values()) {
    const name = costs.get(p.sku)?.name ?? names.get(p.sku) ?? null;
    const b = brandOf(p.sku, name);
    if (brand === "LEAFY_DEW" && b !== "Leafy Dew") continue;
    if (brand === "ZIRO_KART" && b !== "Ziro Kart") continue;
    const cost = costs.get(p.sku);
    let costTotal: number | null = null;
    if (cost) {
      const keptUnits = Math.max(p.unitsSold - p.unitsReturned, 0);
      costTotal = keptUnits * (cost.cost + cost.packaging) + p.unitsReturned * cost.repack;
    } else {
      revenueWithoutCost += p.revenue;
    }
    const profit = costTotal === null ? null : p.revenue - p.fees - costTotal;
    rows.push({
      sku: p.sku,
      productName: name,
      brand: b,
      orders: p.orderIds.size,
      unitsSold: round2(p.unitsSold),
      unitsReturned: round2(p.unitsReturned),
      revenue: round2(p.revenue),
      amazonFees: round2(p.fees),
      productAndPackagingCost: costTotal === null ? null : round2(costTotal),
      profitBeforeAds: profit === null ? null : round2(profit),
      adSpend: input.ads && input.ads.bySku.has(p.sku) ? round2(input.ads.bySku.get(p.sku) as number) : null,
      profitPerUnit: profit === null || p.unitsSold <= 0 ? null : round2(profit / p.unitsSold),
      marginPercent: profit === null || p.revenue <= 0 ? null : round2((profit / p.revenue) * 100),
      status: profit === null ? "NEEDS_COST_DATA" : profit >= 0 ? "PROFIT" : "LOSS"
    });
  }
  rows.sort((a, b) => (b.revenue - a.revenue));

  // 3) Totals. Ad spend and account-level adjustments are for the whole account, so they only
  // appear in the "Both" view.
  const showAccountLevel = brand === "BOTH";
  const sum = (f: (r: MoneyProductRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const revenue = sum((r) => r.revenue);
  const fees = sum((r) => r.amazonFees) - (showAccountLevel ? accountAdjustments : 0);
  const costTotal = sum((r) => r.productAndPackagingCost ?? 0);
  const profitBeforeAds = rows.filter((r) => r.profitBeforeAds !== null).reduce((a, r) => a + (r.profitBeforeAds as number), 0) + (showAccountLevel ? accountAdjustments : 0);
  const adsAccount = input.ads ? input.ads.total : adSpend;
  let adsBrand = 0;
  if (input.ads) {
    for (const [sku, v] of input.ads.bySku) {
      const b = brandOf(sku, costs.get(sku)?.name ?? names.get(sku) ?? null);
      if ((brand === "LEAFY_DEW" && b === "Leafy Dew") || (brand === "ZIRO_KART" && b === "Ziro Kart")) adsBrand += v;
    }
  }
  // "Both" shows the whole account; a single brand shows the ads Amazon tags to that brand's products.
  const ads = showAccountLevel ? adsAccount : adsBrand;
  const orderIds = new Set<string>();
  for (const p of products.values()) { if (rows.some((r) => r.sku === p.sku)) p.orderIds.forEach((o) => orderIds.add(o)); }

  const totals: MoneyTotals = {
    orders: orderIds.size,
    unitsSold: round2(sum((r) => r.unitsSold)),
    unitsReturned: round2(sum((r) => r.unitsReturned)),
    revenue: round2(revenue),
    amazonFees: round2(fees),
    productAndPackagingCost: round2(costTotal),
    profitBeforeAds: round2(profitBeforeAds),
    adSpend: round2(ads),
    profitAfterAds: round2(profitBeforeAds - ads),
    cashMovement: showAccountLevel ? round2(cashMovement) : 0,
    productsNeedingCost: rows.filter((r) => r.status === "NEEDS_COST_DATA").length,
    revenueWithoutCost: round2(rows.filter((r) => r.status === "NEEDS_COST_DATA").reduce((a, r) => a + r.revenue, 0))
  };
  void revenueWithoutCost;

  // 4) Where each Rs 100 went (only when every product has a cost, otherwise it would mislead).
  let perRs100: MoneyRupeeSplit | null = null;
  if (revenue > 0 && totals.productsNeedingCost === 0) {
    let productPart = 0;
    let packagingPart = 0;
    let shipping = 0;
    let closing = 0;
    for (const r of rows) {
      const cost = costs.get(r.sku);
      const p = products.get(r.sku);
      if (!cost || !p) continue;
      const kept = Math.max(p.unitsSold - p.unitsReturned, 0);
      productPart += kept * cost.cost;
      packagingPart += kept * cost.packaging + p.unitsReturned * cost.repack;
      shipping += p.shipping;
      closing += p.closingAndCommission;
    }
    const per = (v: number) => round2((v / revenue) * 100);
    const other = totals.amazonFees - shipping - closing;
    perRs100 = {
      productCost: per(productPart),
      packagingCost: per(packagingPart),
      amazonFees: per(closing),
      shipping: per(shipping),
      returnsAndOther: per(other),
      profitBeforeAds: per(profitBeforeAds),
      adSpend: per(ads),
      profitAfterAds: per(profitBeforeAds - ads)
    };
  }

  const latest = input.available.latest;
  const isStale = latest ? (Date.parse(input.today) - Date.parse(latest)) / 86400000 > 7 : true;
  return {
    window: input.window,
    availableData: { earliest: input.available.earliest, latest, isStale },
    brand,
    adSpendSource: input.ads ? "ADS_REPORTS" : "SETTLEMENT",
    accountLevel: showAccountLevel
      ? { total: round2(-accountAdjustments), items: [...accountItems].map(([label, amount]) => ({ label, amount: round2(amount) })).filter((i) => i.amount !== 0).sort((a, b) => b.amount - a.amount) }
      : { total: 0, items: [] },
    totals,
    perRs100,
    products: rows,
    caveats: CAVEATS
  };
}

export async function getMoneySummary(input: { sellerId: string; startDate?: string; endDate?: string; brand?: MoneyBrandFilter }): Promise<MoneySummaryResponse> {
  const sellerId = input.sellerId || "default";
  const available = await loadDataRange(sellerId);
  const today = new Date().toISOString().slice(0, 10);

  // With no dates given, show the latest 30 days of settlement data that exists.
  let endDate = input.endDate;
  let startDate = input.startDate;
  if (!endDate || !startDate) {
    endDate = available.latest ?? today;
    startDate = new Date(Date.parse(endDate) - (DEFAULT_WINDOW_DAYS - 1) * 86400000).toISOString().slice(0, 10);
  }

  const [lines, costs, names, ads] = await Promise.all([loadAllLines(sellerId, startDate, endDate), loadCosts(sellerId), loadListingNames(sellerId), loadAdData(sellerId, startDate, endDate)]);
  return buildMoneySummaryFromLines({ lines, costs, names, brand: input.brand ?? "BOTH", window: { startDate, endDate }, available, today, ads });
}

// Cancel rate: Amazon marks the account "At Risk" when seller-cancelled orders pass 2% of orders (30 days).
export type CancelRate = { orders: number; cancelled: number; ratePercent: number; level: "OK" | "WATCH" | "AT_RISK"; targetPercent: number; days: number };

export function computeCancelRate(statuses: Array<string | null>, days = 30): CancelRate {
  const orders = statuses.length;
  const cancelled = statuses.filter((s) => /cancel+ed/i.test(s ?? "")).length;
  const ratePercent = orders === 0 ? 0 : Math.round((cancelled / orders) * 10000) / 100;
  const level = ratePercent > 2 ? "AT_RISK" : ratePercent > 1 ? "WATCH" : "OK";
  return { orders, cancelled, ratePercent, level, targetPercent: 2, days };
}

export async function getCancelRate(sellerId: string, days = 30): Promise<CancelRate> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase.from("amazon_sp_orders").select("order_status").eq("seller_id", sellerId).gte("purchase_date", since);
  if (error) throw new Error("Could not load orders for the cancel rate.");
  return computeCancelRate((data ?? []).map((r: { order_status: string | null }) => r.order_status), days);
}

// Returns by reason: Amazon's reason codes in plain English, per product.
const RETURN_REASON_LABELS: Record<string, string> = {
  "CR-DEFECTIVE": "Defective or does not work",
  "CR-SWITCHEROO": "Different from the listing",
  "CR-NOT_COMPATIBLE": "Does not fit or not compatible",
  "CR-DAMAGED_BY_FC": "Damaged before dispatch",
  "CR-DAMAGED_BY_CARRIER": "Damaged in transit",
  "CR-QUALITY_UNACCEPTABLE": "Quality not acceptable",
  "CR-MISSING_PARTS": "Parts missing",
  "CR-NO_REASON_GIVEN": "No reason given",
  "CR-UNWANTED_ITEM": "No longer wanted",
  "CR-ORDERED_WRONG_ITEM": "Ordered the wrong item",
  "CR-FOUND_BETTER_PRICE": "Found a better price",
  "CR-MISSED_ESTIMATED_DELIVERY": "Arrived late",
  "CR-UNAUTHORIZED_PURCHASE": "Did not order it",
  "CR-EXTRA_ITEM": "Received an extra item",
  "CR-WRONG_ITEM": "Received the wrong item",
  "UND-UNKNOWN": "No reason given"
};

export function returnReasonLabel(code: string | null): string {
  const key = (code ?? "").trim().toUpperCase();
  if (!key) return "No reason given";
  return RETURN_REASON_LABELS[key] ?? key.replace(/^(CR|UND)-/, "").replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
}

export type ReturnRow = { sku: string | null; product_name: string | null; reason: string | null; quantity: number | null };
export type ReturnsByReason = {
  totalUnits: number;
  reasons: Array<{ label: string; units: number; percent: number }>;
  products: Array<{ sku: string; name: string; units: number; topReason: string; reasons: Array<{ label: string; units: number }> }>;
};

export function summariseReturns(rows: ReturnRow[]): ReturnsByReason {
  const byReason = new Map<string, number>();
  const byProduct = new Map<string, { name: string; units: number; reasons: Map<string, number> }>();
  let totalUnits = 0;
  for (const row of rows) {
    const units = row.quantity && row.quantity > 0 ? row.quantity : 1;
    const label = returnReasonLabel(row.reason);
    totalUnits += units;
    byReason.set(label, (byReason.get(label) ?? 0) + units);
    const sku = row.sku ?? "Unknown SKU";
    const entry = byProduct.get(sku) ?? { name: row.product_name ?? sku, units: 0, reasons: new Map<string, number>() };
    entry.units += units;
    entry.reasons.set(label, (entry.reasons.get(label) ?? 0) + units);
    byProduct.set(sku, entry);
  }
  const sortDesc = <T extends { units: number }>(a: T, b: T) => b.units - a.units;
  return {
    totalUnits,
    reasons: [...byReason].map(([label, units]) => ({ label, units, percent: totalUnits ? Math.round((units / totalUnits) * 1000) / 10 : 0 })).sort(sortDesc),
    products: [...byProduct].map(([sku, e]) => {
      const reasons = [...e.reasons].map(([label, units]) => ({ label, units })).sort(sortDesc);
      return { sku, name: e.name, units: e.units, topReason: reasons[0]?.label ?? "No reason given", reasons };
    }).sort(sortDesc)
  };
}

export async function getReturnsByReason(sellerId: string, days = 90, brand: MoneyBrandFilter = "BOTH"): Promise<ReturnsByReason & { days: number }> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase.from("amazon_sp_returns").select(`product_name, reason, ${RETURN_KEY_COLUMNS}`).eq("seller_id", sellerId).gte("return_date", since);
  if (error) throw new Error("Could not load returns.");
  const rows = uniqueReturns((data ?? []) as unknown as Array<ReturnRow & StoredReturn>).filter((r) => brandMatches(brand, r.sku, r.product_name));
  return { days, ...summariseReturns(rows) };
}

// "What to do": a few plain-English suggestions. Read only; nothing is changed on Amazon.
export type MoneyAction = { id: string; level: "HIGH" | "MEDIUM" | "LOW"; title: string; detail: string; where: "Money" | "Products"; accountWide?: boolean };

export function buildMoneyActions(input: {
  cancel: CancelRate;
  returns: ReturnsByReason;
  products: Array<{ sku: string; productName: string | null; unitsSold: number; profitBeforeAds: number | null; adSpend?: number | null }>;
  productsNeedingCost: number;
  profitBeforeAds: number;
  adSpend: number;
  cancellationCharges?: number;
  windowLabel?: string;
  recentAds?: { days: number; spend: number; sales: number; orders: number };
  adLimits?: AdLimitRow[];
}): MoneyAction[] {
  const out: MoneyAction[] = [];
  const rupees = (n: number) => `\u20b9${Math.round(Math.abs(n)).toLocaleString("en-IN")}`;
  const { cancel, returns } = input;
  const short = (name: string) => (name.length > 48 ? `${name.slice(0, 45).trim()}...` : name);

  if (cancel.level !== "OK") {
    out.push({
      id: "cancel-rate",
      accountWide: true,
      level: cancel.level === "AT_RISK" ? "HIGH" : "MEDIUM",
      title: `Cancel rate is ${cancel.ratePercent}% (Amazon wants under ${cancel.targetPercent}%)`,
      detail: `${cancel.cancelled} of ${cancel.orders} orders in ${cancel.days} days were cancelled.${input.cancellationCharges && input.cancellationCharges > 0 ? ` Amazon charged ${rupees(input.cancellationCharges)} for cancellations${input.windowLabel ? ` (${input.windowLabel})` : ""}.` : ""} Check why they were cancelled and ship every order on time, or Amazon can switch off your offers.`,
      where: "Money"
    });
  }

  const worst = returns.products[0];
  if (worst && returns.totalUnits > 0 && worst.units >= 3 && worst.units / returns.totalUnits >= 0.4) {
    out.push({
      id: "returns-hotspot",
      level: "HIGH",
      title: `${short(worst.name)} has ${worst.units} of your ${returns.totalUnits} returns`,
      detail: `Main reason: ${worst.topReason.toLowerCase()}. Fix this product before pushing more sales or ads to it.`,
      where: "Money"
    });
  }

  if (input.productsNeedingCost > 0) {
    out.push({
      id: "needs-cost",
      level: "MEDIUM",
      title: `${input.productsNeedingCost} product${input.productsNeedingCost === 1 ? " needs" : "s need"} a cost entered`,
      detail: "Until cost and packaging are filled in, profit for these products is not shown.",
      where: "Products"
    });
  }

  const losing = input.products.filter((p) => p.profitBeforeAds !== null && p.profitBeforeAds < 0 && p.unitsSold > 0).sort((a, b) => (a.profitBeforeAds ?? 0) - (b.profitBeforeAds ?? 0))[0];
  if (losing && losing.profitBeforeAds !== null) {
    out.push({
      id: "losing-product",
      level: "MEDIUM",
      title: `${short(losing.productName ?? losing.sku)} lost ${rupees(losing.profitBeforeAds)} before ads`,
      detail: "Returns or fees are eating the profit. Check its price and return reasons.",
      where: "Money"
    });
  }

  if (input.profitBeforeAds > 0 && input.adSpend > input.profitBeforeAds * 0.6) {
    out.push({
      id: "ads-heavy",
      level: "LOW",
      title: `Ads used ${Math.round((input.adSpend / input.profitBeforeAds) * 100)}% of your profit`,
      detail: `Ad spend ${rupees(input.adSpend)} against profit before ads ${rupees(input.profitBeforeAds)}. Keep ads within your limits.`,
      where: "Money"
    });
  }

  const ra = input.recentAds;
  if (ra && ra.spend >= 300 && ra.sales < ra.spend) {
    out.push({
      id: "ads-not-paying",
      accountWide: true,
      level: "HIGH",
      title: `Ads spent ${rupees(ra.spend)} in ${ra.days} days and brought ${rupees(ra.sales)} in sales`,
      detail: `That is ${ra.orders} order${ra.orders === 1 ? "" : "s"} from ads. Amazon counts ad sales for up to 7 days, so the newest days can still rise. Check which products are taking the spend before it grows.`,
      where: "Money"
    });
  }

  const over = (input.adLimits ?? []).filter((r) => r.status === "OVER");
  if (over.length > 0) {
    const worst = over[0];
    out.push({
      id: "ads-over-limit",
      level: "MEDIUM",
      title: `${over.length} ad product${over.length === 1 ? " is" : "s are"} over your ad limit`,
      detail: `Biggest spender over the limit: ${short(worst.name)} (${rupees(worst.spend)}). ${worst.suggestion}`,
      where: "Money"
    });
  }

  const order = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;
  return out.sort((a, b) => order[a.level] - order[b.level]).slice(0, 5);
}

export async function getMoneyActions(sellerId: string, brand: MoneyBrandFilter = "BOTH"): Promise<MoneyAction[]> {
  const [summary, cancelAll, returns, ads, limits] = await Promise.all([getMoneySummary({ sellerId, brand }), getCancelRate(sellerId, 30), getReturnsByReason(sellerId, 90, brand), getAdsSummary(sellerId, 7, brand), getAdLimits(sellerId, brand)]);
  const cancel = brand === "BOTH" ? cancelAll : computeCancelRate([]); // the cancel rate is account-wide, so it is not shown in a brand view
  return buildMoneyActions({
    cancel,
    returns,
    products: summary.products,
    productsNeedingCost: summary.totals.productsNeedingCost,
    profitBeforeAds: summary.totals.profitBeforeAds ?? 0,
    adSpend: summary.totals.adSpend ?? 0,
    cancellationCharges: summary.accountLevel.items.filter((i) => /cancellation/i.test(i.label)).reduce((a, i) => a + i.amount, 0),
    windowLabel: `${summary.window.startDate} to ${summary.window.endDate}`,
    recentAds: brand === "BOTH" ? { days: 7, spend: ads.totals.spend, sales: ads.totals.sales, orders: ads.totals.orders } : undefined,
    adLimits: limits.rows
  });
}

// Ads view: last N days of Amazon Ads, by day and by product. Read only.
export type AdDay = { day: string; cost: number; sales: number; orders: number; clicks: number };
export type AdsSummary = {
  days: number;
  totals: { spend: number; sales: number; orders: number; clicks: number; acosPercent: number | null; costPerOrder: number | null };
  byDay: AdDay[];
  products: Array<{ sku: string; name: string; spend: number; sales: number; orders: number }>;
  latestDay: string | null;
};

export function summariseAds(byDay: AdDay[], products: Array<{ sku: string; name: string; spend: number; sales: number; orders: number }>, days: number): AdsSummary {
  const sorted = [...byDay].sort((a, b) => (a.day < b.day ? 1 : -1));
  const spend = sorted.reduce((a, d) => a + d.cost, 0);
  const sales = sorted.reduce((a, d) => a + d.sales, 0);
  const orders = sorted.reduce((a, d) => a + d.orders, 0);
  const clicks = sorted.reduce((a, d) => a + d.clicks, 0);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    days,
    totals: { spend: r2(spend), sales: r2(sales), orders, clicks, acosPercent: sales > 0 ? r2((spend / sales) * 100) : null, costPerOrder: orders > 0 ? r2(spend / orders) : null },
    byDay: sorted.map((d) => ({ ...d, cost: r2(d.cost), sales: r2(d.sales) })),
    products: [...products].map((p) => ({ ...p, spend: r2(p.spend), sales: r2(p.sales) })).sort((a, b) => b.spend - a.spend),
    latestDay: sorted[0]?.day ?? null
  };
}

export async function getAdsSummary(sellerId: string, days = 14, brand: MoneyBrandFilter = "BOTH"): Promise<AdsSummary> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  type R = { report_date: string; cost: number | string | null; sales: number | string | null; orders: number | string | null; clicks: number | string | null; advertised_sku?: string | null };
  const load = async (table: string, columns: string): Promise<R[]> => {
    const out: R[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from(table).select(columns).eq("seller_id", sellerId).gte("report_date", since).range(from, from + 999);
      if (error) throw new Error("Could not load ads.");
      const page = (data ?? []) as unknown as R[];
      out.push(...page);
      if (page.length < 1000) break;
    }
    return out;
  };
  const [campaignRowsAll, productRowsAll, nameOf] = await Promise.all([
    load("amazon_ads_campaign_daily_metrics", "report_date, cost, sales, orders, clicks"),
    load("amazon_ads_advertised_product_daily_metrics", "report_date, cost, sales, orders, clicks, advertised_sku"),
    loadSkuNames(sellerId)
  ]);
  // Campaign rows carry no product, so a brand view counts only what Amazon tags to that brand's products.
  const productRows = productRowsAll.filter((r) => brandMatches(brand, r.advertised_sku ?? null, r.advertised_sku ? nameOf.get(r.advertised_sku) ?? null : null));
  const campaignRows = brand === "BOTH" ? campaignRowsAll : [];
  const aggregate = (rows: R[]) => {
    const m = new Map<string, AdDay>();
    for (const r of rows) {
      const day = String(r.report_date).slice(0, 10);
      const d = m.get(day) ?? { day, cost: 0, sales: 0, orders: 0, clicks: 0 };
      d.cost += num(r.cost); d.sales += num(r.sales); d.orders += num(r.orders); d.clicks += num(r.clicks);
      m.set(day, d);
    }
    return m;
  };
  const a = aggregate(campaignRows);
  const b = aggregate(productRows);
  const byDay: AdDay[] = [];
  for (const day of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(day);
    const y = b.get(day);
    byDay.push(!x ? (y as AdDay) : !y ? x : y.cost > x.cost ? y : x); // the report with more spend wins; never summed
  }
  const bySku = new Map<string, { spend: number; sales: number; orders: number }>();
  for (const r of productRows) {
    if (!r.advertised_sku) continue;
    const e = bySku.get(r.advertised_sku) ?? { spend: 0, sales: 0, orders: 0 };
    e.spend += num(r.cost); e.sales += num(r.sales); e.orders += num(r.orders);
    bySku.set(r.advertised_sku, e);
  }
  const products = [...bySku].map(([sku, e]) => ({ sku, name: nameOf.get(sku) ?? sku, ...e }));
  return summariseAds(byDay, products, days);
}

// Ad limits (your rules): a product that sells (5+ orders in 14 days) may spend up to Rs 30 of ads per order;
// every other product up to Rs 60 per order. Suggestions only; nothing is changed on Amazon.
export const AD_LIMIT_SELLING = 30;
export const AD_LIMIT_OTHER = 60;
export const SELLING_ORDERS_IN_14_DAYS = 5;

// Your own numbers, saved in the app. Defaults are the rules you gave on 3 Dec 2026.
export type AdRules = { adLimitSelling: number; adLimitOther: number; sellingOrders: number };
export const DEFAULT_AD_RULES: AdRules = { adLimitSelling: AD_LIMIT_SELLING, adLimitOther: AD_LIMIT_OTHER, sellingOrders: SELLING_ORDERS_IN_14_DAYS };

export function validateAdRules(input: Partial<Record<keyof AdRules, unknown>>): { ok: true; rules: AdRules } | { ok: false; message: string } {
  const toNum = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
  const adLimitSelling = toNum(input.adLimitSelling);
  const adLimitOther = toNum(input.adLimitOther);
  const sellingOrders = toNum(input.sellingOrders);
  if (![adLimitSelling, adLimitOther, sellingOrders].every((n) => Number.isFinite(n))) return { ok: false, message: "All three numbers are required." };
  if (adLimitSelling < 1 || adLimitSelling > 1000 || adLimitOther < 1 || adLimitOther > 1000) return { ok: false, message: "Ad limits must be between Rs 1 and Rs 1,000 per order." };
  if (adLimitSelling > adLimitOther) return { ok: false, message: "The limit for selling products cannot be higher than the limit for the others." };
  if (!Number.isInteger(sellingOrders) || sellingOrders < 1 || sellingOrders > 100) return { ok: false, message: "Orders needed to count as selling must be a whole number from 1 to 100." };
  return { ok: true, rules: { adLimitSelling, adLimitOther, sellingOrders } };
}

export async function getAdRules(sellerId: string): Promise<AdRules> {
  const { data, error } = await supabase.from("founder_rules").select("rule_key, rule_value").eq("seller_id", sellerId);
  if (error) return DEFAULT_AD_RULES; // never block the screens because settings could not be read
  const map = new Map((data ?? []).map((r: { rule_key: string; rule_value: number | string }) => [r.rule_key, Number(r.rule_value)]));
  const pick = (k: keyof AdRules) => (Number.isFinite(map.get(k)) ? (map.get(k) as number) : DEFAULT_AD_RULES[k]);
  return { adLimitSelling: pick("adLimitSelling"), adLimitOther: pick("adLimitOther"), sellingOrders: pick("sellingOrders") };
}

export async function saveAdRules(sellerId: string, rules: AdRules): Promise<AdRules> {
  const rows = (Object.keys(rules) as Array<keyof AdRules>).map((k) => ({ seller_id: sellerId, rule_key: k, rule_value: rules[k], updated_at: new Date().toISOString() }));
  const { error } = await supabase.from("founder_rules").upsert(rows, { onConflict: "seller_id,rule_key" });
  if (error) throw new Error("Could not save your rules.");
  return rules;
}

export type AdLimitRow = {
  sku: string;
  name: string;
  spend: number;
  totalOrders: number;
  adOrders: number;
  selling: boolean;
  limitPerOrder: number;
  spendPerOrder: number | null;
  status: "OVER" | "WATCH" | "OK";
  suggestion: string;
};

export function evaluateAdLimits(
  products: Array<{ sku: string; name: string; spend: number; orders: number }>,
  ordersBySku: Map<string, number>,
  rules: AdRules = DEFAULT_AD_RULES
): AdLimitRow[] {
  const order = { OVER: 0, WATCH: 1, OK: 2 } as const;
  return products
    .filter((p) => p.spend > 0)
    .map((p): AdLimitRow => {
      const totalOrders = ordersBySku.get(p.sku) ?? 0;
      const selling = totalOrders >= rules.sellingOrders;
      const limitPerOrder = selling ? rules.adLimitSelling : rules.adLimitOther;
      const spendPerOrder = totalOrders > 0 ? Math.round((p.spend / totalOrders) * 100) / 100 : null;
      let status: AdLimitRow["status"];
      if (spendPerOrder === null) status = p.spend > limitPerOrder ? "OVER" : "WATCH";
      else status = spendPerOrder > limitPerOrder ? "OVER" : spendPerOrder > limitPerOrder * 0.8 ? "WATCH" : "OK";
      const suggestion =
        status === "OK" ? "Within your limit."
        : spendPerOrder === null ? (status === "OVER" ? "Spent more than one order's allowance with no orders. Suggest pausing or cutting the bid (needs your approval)." : "No orders yet but still within one order's allowance. Watch it.")
        : status === "OVER" ? `Spending about Rs ${Math.round(spendPerOrder)} per order against your Rs ${limitPerOrder} limit. Suggest lowering the bid or pausing (needs your approval).`
        : `Close to your Rs ${limitPerOrder} limit. Watch it.`;
      return { sku: p.sku, name: p.name, spend: Math.round(p.spend * 100) / 100, totalOrders, adOrders: p.orders, selling, limitPerOrder, spendPerOrder, status, suggestion };
    })
    .sort((a, b) => order[a.status] - order[b.status] || b.spend - a.spend);
}

export async function getAdLimits(sellerId: string, brand: MoneyBrandFilter = "BOTH"): Promise<{ days: number; rules: AdRules; rows: AdLimitRow[] }> {
  const days = 14;
  const rules = await getAdRules(sellerId);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const ads = await getAdsSummary(sellerId, days, brand);
  const { data: orders, error } = await supabase.from("amazon_sp_orders").select("amazon_order_id, order_status").eq("seller_id", sellerId).gte("purchase_date", since);
  if (error) throw new Error("Could not load orders for ad limits.");
  const live = (orders ?? []).filter((o: { order_status: string | null }) => !/cancel+ed/i.test(o.order_status ?? "")).map((o: { amazon_order_id: string }) => o.amazon_order_id);
  const perSku = new Map<string, Set<string>>();
  for (let i = 0; i < live.length; i += 150) {
    const { data: items, error: itemError } = await supabase.from("amazon_sp_order_items").select("sku, amazon_order_id").eq("seller_id", sellerId).in("amazon_order_id", live.slice(i, i + 150));
    if (itemError) throw new Error("Could not load order items for ad limits.");
    for (const it of (items ?? []) as Array<{ sku: string | null; amazon_order_id: string }>) {
      if (!it.sku) continue;
      const set = perSku.get(it.sku) ?? new Set<string>();
      set.add(it.amazon_order_id);
      perSku.set(it.sku, set);
    }
  }
  const ordersBySku = new Map([...perSku].map(([sku, set]) => [sku, set.size]));
  return { days, rules, rows: evaluateAdLimits(ads.products, ordersBySku, rules) };
}

// Turns "over limit with no orders" ad products into approval items. Nothing is changed on Amazon:
// the item waits in the approvals list, and live execution stays off (shadow mode).
export function proposalCandidates(rows: AdLimitRow[]): AdLimitRow[] {
  return rows.filter((r) => r.status === "OVER" && r.totalOrders === 0);
}

export async function createAdLimitProposals(sellerId: string): Promise<{ created: number; existing: number; items: Array<{ sku: string; name: string; created: boolean }> }> {
  const { rows } = await getAdLimits(sellerId);
  const items: Array<{ sku: string; name: string; created: boolean }> = [];
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  for (const r of proposalCandidates(rows)) {
    const { data: camps } = await supabase.from("amazon_ads_advertised_product_daily_metrics").select("campaign_name").eq("seller_id", sellerId).eq("advertised_sku", r.sku).gte("report_date", since);
    const campaigns = [...new Set((camps ?? []).map((c: { campaign_name: string | null }) => c.campaign_name).filter(Boolean))] as string[];
    const result = await ensureActionLedgerAction({
      sellerId,
      source: "SYSTEM",
      sourceId: `ad-limit:${r.sku}`,
      actionType: "PAUSE_OR_REDUCE_SPEND_AFTER_APPROVAL",
      entityType: "SKU",
      entityId: r.sku,
      sku: r.sku,
      title: `Pause or cut ads on ${r.name.length > 60 ? `${r.name.slice(0, 57)}...` : r.name}`,
      summary: `Spent Rs ${Math.round(r.spend)} on ads in 14 days with no orders. Your limit is Rs ${r.limitPerOrder} per order, so this is already past one order's allowance.`,
      recommendedAction: "PAUSE_OR_REDUCE_ADS_AFTER_APPROVAL",
      expectedProfitImpact: Math.round(r.spend),
      riskLevel: "MEDIUM",
      confidenceLabel: "MEDIUM",
      approvalTier: "TIER_2",
      requiresApproval: true,
      state: "WAITING_FOR_APPROVAL",
      approvalStatus: "PENDING",
      payload: { adSpend14Days: r.spend, orders14Days: r.totalOrders, limitPerOrder: r.limitPerOrder, campaigns, shadowMode: true, externalExecution: false },
      evidence: { reason: r.suggestion, source: "Amazon Ads daily reports and saved orders, last 14 days" },
      guardrails: { founderApprovalRequired: true, noAmazonChangeWithoutApproval: true }
    });
    items.push({ sku: r.sku, name: r.name, created: result.created });
  }
  return { created: items.filter((i) => i.created).length, existing: items.filter((i) => !i.created).length, items };
}

// This week vs last week (7 days each, ending yesterday). Profit is left out on purpose:
// Amazon settlements arrive about a week late, so the newest week's profit would be a guess.
export type WeekNumbers = { orders: number; sales: number; cancelled: number; adSpend: number; adOrders: number; adSales: number; returns: number };
export type WeeklyRow = { key: string; label: string; thisWeek: number | null; lastWeek: number | null; unit: "count" | "rupees"; better: "UP" | "DOWN"; verdict: "BETTER" | "WORSE" | "SAME" | "UNKNOWN" };

export function buildWeeklyRows(cur: WeekNumbers, prev: WeekNumbers): WeeklyRow[] {
  const per = (spend: number, orders: number): number | null => (orders > 0 ? Math.round((spend / orders) * 100) / 100 : null);
  const defs: Array<{ key: string; label: string; unit: "count" | "rupees"; better: "UP" | "DOWN"; a: number | null; b: number | null }> = [
    { key: "orders", label: "Orders", unit: "count", better: "UP", a: cur.orders, b: prev.orders },
    { key: "sales", label: "Sales", unit: "rupees", better: "UP", a: Math.round(cur.sales), b: Math.round(prev.sales) },
    { key: "adSpend", label: "Ad spend", unit: "rupees", better: "DOWN", a: Math.round(cur.adSpend), b: Math.round(prev.adSpend) },
    { key: "adCostPerOrder", label: "Ad cost per ad order", unit: "rupees", better: "DOWN", a: per(cur.adSpend, cur.adOrders), b: per(prev.adSpend, prev.adOrders) },
    { key: "returns", label: "Units returned", unit: "count", better: "DOWN", a: cur.returns, b: prev.returns },
    { key: "cancelled", label: "Orders cancelled", unit: "count", better: "DOWN", a: cur.cancelled, b: prev.cancelled }
  ];
  return defs.map((d) => {
    let verdict: WeeklyRow["verdict"] = "UNKNOWN";
    if (d.a !== null && d.b !== null) verdict = d.a === d.b ? "SAME" : (d.a > d.b) === (d.better === "UP") ? "BETTER" : "WORSE";
    else if (d.key === "adCostPerOrder" && d.a === null && d.b !== null) verdict = "WORSE"; // spent but no ad orders
    return { key: d.key, label: d.label, thisWeek: d.a, lastWeek: d.b, unit: d.unit, better: d.better, verdict };
  });
}

export async function getWeeklyComparison(sellerId: string): Promise<{ thisWeek: { from: string; to: string }; lastWeek: { from: string; to: string }; rows: WeeklyRow[]; note: string }> {
  const dayMs = 24 * 60 * 60 * 1000;
  const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const todayMs = Date.parse(ymd(Date.now()));
  const win = (fromOffset: number, toOffset: number) => ({ from: ymd(todayMs - fromOffset * dayMs), to: ymd(todayMs - toOffset * dayMs) });
  const thisWeek = win(7, 1);
  const lastWeek = win(14, 8);
  const inWin = (day: string, w: { from: string; to: string }) => day >= w.from && day <= w.to;

  const [{ data: orders, error: oe }, { data: returns, error: re }, ads] = await Promise.all([
    supabase.from("amazon_sp_orders").select("order_status, order_total_amount, purchase_date").eq("seller_id", sellerId).gte("purchase_date", `${lastWeek.from}T00:00:00Z`).lte("purchase_date", `${thisWeek.to}T23:59:59Z`),
    supabase.from("amazon_sp_returns").select(RETURN_KEY_COLUMNS).eq("seller_id", sellerId).gte("return_date", `${lastWeek.from}T00:00:00Z`).lte("return_date", `${thisWeek.to}T23:59:59Z`),
    getAdsSummary(sellerId, 16)
  ]);
  if (oe || re) throw new Error("Could not load the weekly comparison.");

  const empty = (): WeekNumbers => ({ orders: 0, sales: 0, cancelled: 0, adSpend: 0, adOrders: 0, adSales: 0, returns: 0 });
  const cur = empty();
  const prev = empty();
  const pick = (day: string): WeekNumbers | null => (inWin(day, thisWeek) ? cur : inWin(day, lastWeek) ? prev : null);

  for (const o of (orders ?? []) as Array<{ order_status: string | null; order_total_amount: number | string | null; purchase_date: string }>) {
    const w = pick(String(o.purchase_date).slice(0, 10));
    if (!w) continue;
    if (/cancel+ed/i.test(o.order_status ?? "")) { w.cancelled += 1; continue; }
    w.orders += 1;
    w.sales += num(o.order_total_amount);
  }
  for (const r of uniqueReturns((returns ?? []) as unknown as Array<{ quantity: number | null; return_date: string } & StoredReturn>)) {
    const w = pick(String(r.return_date).slice(0, 10));
    if (w) w.returns += r.quantity && r.quantity > 0 ? r.quantity : 1;
  }
  for (const d of ads.byDay) {
    const w = pick(d.day);
    if (!w) continue;
    w.adSpend += d.cost; w.adOrders += d.orders; w.adSales += d.sales;
  }
  return {
    thisWeek,
    lastWeek,
    rows: buildWeeklyRows(cur, prev),
    note: "Profit is not compared week by week because Amazon pays out settlements about a week late. Ad sales are credited for up to 7 days, so ad cost per order for the newest days can still improve."
  };
}

// Morning snapshot: yesterday and the last 7 days in a few plain numbers.
export type MorningDay = { orders: number; sales: number; adSpend: number; adOrders: number };
export function buildMorningSnapshot(days: Map<string, MorningDay>, yesterday: string, weekDays: string[]): { yesterday: MorningDay; last7: MorningDay } {
  const zero = (): MorningDay => ({ orders: 0, sales: 0, adSpend: 0, adOrders: 0 });
  const add = (a: MorningDay, b: MorningDay): MorningDay => ({ orders: a.orders + b.orders, sales: a.sales + b.sales, adSpend: a.adSpend + b.adSpend, adOrders: a.adOrders + b.adOrders });
  const r = (d: MorningDay): MorningDay => ({ ...d, sales: Math.round(d.sales), adSpend: Math.round(d.adSpend) });
  return { yesterday: r(days.get(yesterday) ?? zero()), last7: r(weekDays.reduce((acc, d) => add(acc, days.get(d) ?? zero()), zero())) };
}

export async function getMorningSnapshot(sellerId: string, brand: MoneyBrandFilter = "BOTH") {
  const dayMs = 24 * 60 * 60 * 1000;
  const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const todayMs = Date.parse(ymd(Date.now()));
  const weekDays = Array.from({ length: 7 }, (_, i) => ymd(todayMs - (i + 1) * dayMs));
  const [{ data: orders, error }, ads, cancel] = await Promise.all([
    supabase.from("amazon_sp_orders").select("amazon_order_id, order_status, order_total_amount, purchase_date").eq("seller_id", sellerId).gte("purchase_date", `${weekDays[6]}T00:00:00Z`).lte("purchase_date", `${weekDays[0]}T23:59:59Z`),
    getAdsSummary(sellerId, 9, brand),
    getCancelRate(sellerId, 30)
  ]);
  if (error) throw new Error("Could not load the morning snapshot.");
  // In a brand view an order counts when any of its items belongs to that brand.
  let allowedOrders: Set<string> | null = null;
  if (brand !== "BOTH") {
    const names = await loadSkuNames(sellerId);
    const ids = ((orders ?? []) as Array<{ amazon_order_id?: string }>).map((o) => o.amazon_order_id).filter(Boolean) as string[];
    allowedOrders = new Set<string>();
    for (let i = 0; i < ids.length; i += 150) {
      const { data: items } = await supabase.from("amazon_sp_order_items").select("sku, amazon_order_id").eq("seller_id", sellerId).in("amazon_order_id", ids.slice(i, i + 150));
      for (const it of (items ?? []) as Array<{ sku: string | null; amazon_order_id: string }>) if (brandMatches(brand, it.sku, it.sku ? names.get(it.sku) ?? null : null)) allowedOrders.add(it.amazon_order_id);
    }
  }
  const days = new Map<string, MorningDay>();
  const day = (k: string): MorningDay => { const d = days.get(k) ?? { orders: 0, sales: 0, adSpend: 0, adOrders: 0 }; days.set(k, d); return d; };
  for (const o of (orders ?? []) as Array<{ amazon_order_id?: string; order_status: string | null; order_total_amount: number | string | null; purchase_date: string }>) {
    if (/cancel+ed/i.test(o.order_status ?? "")) continue;
    if (allowedOrders && !(o.amazon_order_id && allowedOrders.has(o.amazon_order_id))) continue;
    const d = day(String(o.purchase_date).slice(0, 10));
    d.orders += 1; d.sales += num(o.order_total_amount);
  }
  for (const a of ads.byDay) { const d = day(a.day); d.adSpend += a.cost; d.adOrders += a.orders; }
  return { brand, yesterdayDate: weekDays[0], adsLatestDay: ads.latestDay, ...buildMorningSnapshot(days, weekDays[0], weekDays), cancel };
}


function short(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max - 3).trim()}...` : text;
}

// ---- Content queue: what is waiting for your review (read-only) ----
export type ContentItem = { kind: "LISTING" | "SOCIAL"; id: string; title: string; detail: string; waiting: boolean; when: string | null };
export type ContentQueue = {
  waitingListing: number;
  waitingSocial: number;
  approvedUpcomingSocial: number;
  items: ContentItem[];
};

export type ListingDraftRow = { id: string; sku: string | null; product_name: string | null; draft_type: string | null; reason: string | null; status: string };
export type SocialDraftRow = { id: string; planned_date: string | null; platform: string | null; format: string | null; caption: string | null; status: string; product_asin: string | null };

export function buildContentQueue(listing: ListingDraftRow[], social: SocialDraftRow[], today: string, brand: MoneyBrandFilter = "BOTH", asinBrand: Map<string, string> = new Map()): ContentQueue {
  const items: ContentItem[] = [];
  let waitingListing = 0;
  let waitingSocial = 0;
  let approvedUpcomingSocial = 0;
  for (const d of listing) {
    if (d.status !== "DRAFTED") continue;
    if (!brandMatches(brand, d.sku ?? "", d.product_name ?? "")) continue;
    waitingListing += 1;
    items.push({ kind: "LISTING", id: d.id, title: short(d.product_name ?? d.sku ?? "Listing", 60), detail: (d.draft_type ?? "Listing change").replace(/_/g, " ").toLowerCase() + (d.reason ? ": " + short(d.reason, 90) : ""), waiting: true, when: null });
  }
  for (const d of social) {
    if (d.status === "REJECTED") continue;
    const approved = d.status === "APPROVED";
    const upcoming = !!d.planned_date && d.planned_date >= today;
    if (approved && !upcoming) continue;
    const productBrand = d.product_asin ? asinBrand.get(d.product_asin) : undefined;
    if (brand !== "BOTH" && productBrand && productBrand !== brand) continue;
    if (approved) approvedUpcomingSocial += 1; else waitingSocial += 1;
    items.push({ kind: "SOCIAL", id: d.id, title: `${d.platform ?? "Social"} ${d.format ?? "post"}`.trim(), detail: short(d.caption ?? "", 100), waiting: !approved, when: d.planned_date });
  }
  items.sort((a, b) => Number(b.waiting) - Number(a.waiting) || (a.when ?? "9999").localeCompare(b.when ?? "9999"));
  return { waitingListing, waitingSocial, approvedUpcomingSocial, items: items.slice(0, 30) };
}

export async function getContentQueue(sellerId: string, brand: MoneyBrandFilter = "BOTH"): Promise<ContentQueue> {
  const [l, so] = await Promise.all([
    supabase.from("listing_optimization_drafts").select("id, sku, product_name, draft_type, reason, status").eq("seller_id", sellerId).eq("status", "DRAFTED").limit(200),
    supabase.from("social_post_drafts").select("id, planned_date, platform, format, caption, status, product_asin").eq("seller_id", sellerId).neq("status", "REJECTED").order("planned_date", { ascending: true }).limit(200)
  ]);
  const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  return buildContentQueue((l.data ?? []) as ListingDraftRow[], (so.data ?? []) as SocialDraftRow[], today, brand);
}

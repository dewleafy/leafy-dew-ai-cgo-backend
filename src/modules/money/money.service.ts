import { supabase } from "../../db/supabase";
import { MoneyBrandFilter, MoneyProductRow, MoneyRupeeSplit, MoneySummaryResponse, MoneyTotals } from "./money.types";

// Money view (slice 2): real profit from Amazon's own settlement lines plus the product and
// packaging cost the owner entered. Read only: it never writes anything and never touches Amazon.
//
// What counts as income or cost (same convention as the profit calculator):
// - Counted: product price (Principal), promo rebates, closing fee, refund commission, Easy Ship charge,
//   postage, cancellation charges, and the GST on those fees (treated as a cost, to stay on the safe side).
// - Not counted: GST collected from buyers (Product Tax) and TCS. They pass through the account
//   (TCS is reclaimed later), so they are not profit or loss. They do appear in "cash movement".
// - Ad spend comes from the "Cost of Advertising" lines in the settlement, for the whole account.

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
  "GST collected from buyers and TCS are left out of profit. Amazon fees include their GST, counted as a cost.",
  "A returned unit is counted as back in stock: only the repackaging cost (Rs 10 unless set otherwise) is lost. Damaged returns that Amazon repays through a SAFE-T claim are not tracked yet.",
  "Ad spend is the account total from the settlement. It is not split by product yet.",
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

export function buildMoneySummaryFromLines(input: {
  lines: SettlementLine[];
  costs: Map<string, { name: string | null; cost: number; packaging: number; repack: number }>;
  names: Map<string, string>;
  brand: MoneyBrandFilter;
  window: { startDate: string; endDate: string };
  available: { earliest: string | null; latest: string | null };
  today: string;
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

  for (const l of lines) {
    const amount = num(l.amount);
    cashMovement += amount;
    const type = l.transaction_type ?? "";
    const amountType = l.amount_type ?? "";
    const description = l.amount_description ?? "";

    if (amountType === "Cost of Advertising") { adSpend += -amount; continue; }
    if (description === "Payable to Amazon") continue; // a transfer, not profit or loss
    if (amountType === "ItemTCS" || description === "Product Tax" || description === "Product tax discount") continue;

    // Which product does this line belong to?
    let targets: Array<[string, number]> = [];
    if (l.sku) {
      targets = [[l.sku, 1]];
    } else if (l.amazon_order_id && orderSkus.has(l.amazon_order_id)) {
      const bySku = orderSkus.get(l.amazon_order_id)!;
      const total = [...bySku.values()].reduce((a, b) => a + b, 0) || 1;
      targets = [...bySku.entries()].map(([sku, principal]) => [sku, principal / total]);
    }
    if (targets.length === 0) { accountAdjustments += amount; continue; }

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
  const ads = showAccountLevel ? adSpend : 0;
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

  const [lines, costs, names] = await Promise.all([loadAllLines(sellerId, startDate, endDate), loadCosts(sellerId), loadListingNames(sellerId)]);
  return buildMoneySummaryFromLines({ lines, costs, names, brand: input.brand ?? "BOTH", window: { startDate, endDate }, available, today });
}

import { supabase } from "../../db/supabase";
import { cleanText, logSafeAmazonSpError, toNumberOrNull } from "../amazon-sp/amazon-sp-utils";
import { AmazonSpOrderItemRow, AmazonSpOrderRow } from "../amazon-sp/amazon-sp.types";
import { listProductPassports } from "../product-passports/product-passports.service";
import { listProductEconomics } from "../product-economics/product-economics.service";
import { SafeProductEconomicsRow } from "../product-economics/product-economics.types";
import { getEarliestAdvertisedProductMetricDate, listAdvertisedProductMetricsForDateRange } from "../amazon-ads/amazon-ads-report.service";
import {
  OrderEconomicsBasis,
  OrderEconomicsFeeBreakdown,
  OrderEconomicsLine,
  OrderEconomicsOrderRow,
  OrderEconomicsProductRollup,
  OrderEconomicsProfitStatus,
  OrderEconomicsResponse,
  OrderEconomicsSummary
} from "./order-economics.types";
import { goodsCost, netRevenueExGst, SettlementLine, SettlementSummary, summariseSettlement } from "./order-profit";

// A small tolerance band so tiny rounding noise (a few paise) doesn't get
// labelled PROFIT or LOSS. Anything within +/- this amount is BREAKEVEN.
const BREAKEVEN_TOLERANCE_RUPEES = 1;

const CAVEATS: string[] = [
  "Orders marked Actual use Amazon's own settlement lines: price, fees, shipping, refunds. GST on the sale is removed, GST on Amazon fees and TCS are counted back as credits. Please confirm this GST treatment with your accountant.",
  "Orders marked Estimate are not settled yet. They use the saved fee estimate and a return reserve, so they will change when Amazon settles them.",
  "Ad spend is pooled per ASIN per day across every campaign that advertised it, then split across that day's real orders for the same product (by quantity) — this is not Amazon's own last-click campaign attribution.",
  "An order shown as Actual can still change if it is returned later.",
  "Cancelled orders are not listed. Their Amazon cancellation charges are subtracted from net profit.",
  "A product with no saved cost data in Product Economics shows as \"Needs cost data\" instead of a guessed profit number.",
  "Customer details are limited to the ship-to city/state/postal code Amazon's general order report provides. Buyer name and street address are Amazon-restricted PII that this app does not currently have separate approved access to.",
  "\"Repeat customer\" is an approximate signal based on matching ship-to city/state/postal code across orders, not a verified buyer identity (Amazon does not expose buyer name or email to this app). Two different households that share a delivery address — an apartment block, an office, a PO box — can show as a false match, and this signal can only see orders whose ship-to data has been backfilled."
];

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeKey(value: string | null | undefined): string | null {
  const cleaned = cleanText(value);
  return cleaned ? cleaned.toLowerCase() : null;
}

function isCancelledStatus(status: string | null): boolean {
  const normalized = status?.toLowerCase() ?? "";
  return normalized.includes("cancelled") || normalized.includes("canceled");
}

function toDateKey(value: string | null): string | null {
  if (!value) return null;
  return value.slice(0, 10);
}

function classifyProfitStatus(estimatedProfit: number | null): OrderEconomicsProfitStatus {
  if (estimatedProfit === null) return "NEEDS_COST_DATA";
  if (estimatedProfit > BREAKEVEN_TOLERANCE_RUPEES) return "PROFIT";
  if (estimatedProfit < -BREAKEVEN_TOLERANCE_RUPEES) return "LOSS";
  return "BREAKEVEN";
}

async function loadSettlementsByOrderId(sellerId: string, orderIds: string[]): Promise<Map<string, SettlementLine[]>> {
  const byOrder = new Map<string, SettlementLine[]>();
  const PAGE = 1000;
  for (let start = 0; start < orderIds.length; start += 100) {
    const chunk = orderIds.slice(start, start + 100);
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from("amazon_sp_settlements")
        .select("id, amazon_order_id, transaction_type, amount_type, amount_description, amount")
        .eq("seller_id", sellerId)
        .in("amazon_order_id", chunk)
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) {
        logSafeAmazonSpError("Could not load settlement lines for order economics.", error);
        throw new Error("Could not load settlement lines for order economics.");
      }
      const rows = (data ?? []) as Array<SettlementLine & { amazon_order_id: string }>;
      for (const row of rows) {
        const list = byOrder.get(row.amazon_order_id) ?? [];
        list.push(row);
        byOrder.set(row.amazon_order_id, list);
      }
      if (rows.length < PAGE) break;
    }
  }
  return byOrder;
}

function isReturnStatus(status: string | null): boolean {
  return /return|reject|undeliver/i.test(status ?? "");
}

function actualBreakdownRows(s: SettlementSummary, share: number, goods: number): Array<{ label: string; amount: number }> {
  const part = (v: number) => roundTwo(v * share);
  return [
    { label: "Amazon paid (after its fees and shipping)", amount: part(s.payout) },
    { label: "TCS credit added back", amount: part(-s.tcs) },
    { label: "GST on the sale removed", amount: part(-s.gstOnSale) },
    { label: "GST credit on Amazon fees", amount: part(-s.gstOnFees) },
    { label: "Product and packaging cost", amount: -goods }
  ];
}

async function loadOrdersAndItems(sellerId: string, startDate: string, endDate: string): Promise<{
  orders: AmazonSpOrderRow[];
  itemsByOrderId: Map<string, AmazonSpOrderItemRow[]>;
}> {
  const rangeStart = `${startDate}T00:00:00.000Z`;
  const rangeEnd = `${endDate}T23:59:59.999Z`;

  const { data: orderData, error: orderError } = await supabase
    .from("amazon_sp_orders")
    .select("*")
    .eq("seller_id", sellerId)
    .gte("purchase_date", rangeStart)
    .lte("purchase_date", rangeEnd)
    .order("purchase_date", { ascending: false })
    .limit(1000);

  if (orderError) {
    logSafeAmazonSpError("Could not load Amazon SP-API orders for order economics.", orderError);
    throw new Error("Could not load Amazon SP-API orders for order economics.");
  }

  const orders = (orderData ?? []) as AmazonSpOrderRow[];
  const orderIds = orders.map((order) => order.amazon_order_id);

  if (orderIds.length === 0) {
    return { orders: [], itemsByOrderId: new Map() };
  }

  const { data: itemData, error: itemError } = await supabase
    .from("amazon_sp_order_items")
    .select("*")
    .eq("seller_id", sellerId)
    .in("amazon_order_id", orderIds);

  if (itemError) {
    logSafeAmazonSpError("Could not load Amazon SP-API order items for order economics.", itemError);
    throw new Error("Could not load Amazon SP-API order items for order economics.");
  }

  const itemsByOrderId = new Map<string, AmazonSpOrderItemRow[]>();
  for (const item of (itemData ?? []) as AmazonSpOrderItemRow[]) {
    const list = itemsByOrderId.get(item.amazon_order_id) ?? [];
    list.push(item);
    itemsByOrderId.set(item.amazon_order_id, list);
  }

  return { orders, itemsByOrderId };
}

function extractShipToInfo(rawPayload: Record<string, unknown> | null): {
  shipToCity: string | null;
  shipToState: string | null;
  shipToPostalCode: string | null;
  shipToCountry: string | null;
} {
  const payload = rawPayload ?? {};
  return {
    shipToCity: cleanText(typeof payload.shipCity === "string" ? payload.shipCity : null),
    shipToState: cleanText(typeof payload.shipState === "string" ? payload.shipState : null),
    shipToPostalCode: cleanText(typeof payload.shipPostalCode === "string" ? payload.shipPostalCode : null),
    shipToCountry: cleanText(typeof payload.shipCountry === "string" ? payload.shipCountry : null)
  };
}

function shipToAddressKey(shipTo: { shipToCity: string | null; shipToState: string | null; shipToPostalCode: string | null }): string | null {
  const city = normalizeKey(shipTo.shipToCity);
  const state = normalizeKey(shipTo.shipToState);
  const postal = normalizeKey(shipTo.shipToPostalCode);
  // Postal code alone is the strongest signal Amazon gives us (city/state
  // names vary in casing/spelling across orders); require at least postal
  // code + one of city/state so two same-named-but-different towns can't
  // collide.
  if (!postal || (!city && !state)) return null;
  return `${postal}|${city ?? ""}|${state ?? ""}`;
}

// A repeat-customer signal built only from ship-to address matching, since
// Amazon does not give this app the buyer's real name or email (that needs
// a separate, Amazon-approved restricted-data grant this app does not have —
// see the caveat on this response). This scans the seller's FULL order
// history, not just the requested date range, so a customer who ordered
// three months ago still counts as a "repeat" today, and only strengthens
// as more historical orders get their ship-to data backfilled.
type ShipToAddressHistoryEntry = {
  shipToOrderCount: number;
  otherOrders: Array<{ amazonOrderId: string; purchaseDate: string | null; orderRevenue: number; productSummary: string | null }>;
};

async function loadShipToAddressHistory(sellerId: string): Promise<Map<string, ShipToAddressHistoryEntry>> {
  const { data: allOrders, error } = await supabase
    .from("amazon_sp_orders")
    .select("amazon_order_id, purchase_date, order_status, raw_payload")
    .eq("seller_id", sellerId)
    .limit(2000);

  if (error) {
    logSafeAmazonSpError("Could not load Amazon SP-API order history for repeat-customer matching.", error);
    return new Map();
  }

  const rows = (allOrders ?? []) as Array<Pick<AmazonSpOrderRow, "amazon_order_id" | "purchase_date" | "order_status" | "raw_payload">>;
  const groups = new Map<string, Array<{ amazonOrderId: string; purchaseDate: string | null }>>();

  for (const row of rows) {
    if (isCancelledStatus(row.order_status)) continue;
    const shipTo = extractShipToInfo(row.raw_payload as Record<string, unknown> | null);
    const key = shipToAddressKey(shipTo);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push({ amazonOrderId: row.amazon_order_id, purchaseDate: row.purchase_date });
    groups.set(key, list);
  }

  const repeatGroups = new Map<string, Array<{ amazonOrderId: string; purchaseDate: string | null }>>();
  const involvedOrderIds = new Set<string>();
  for (const [key, list] of groups.entries()) {
    if (list.length < 2) continue;
    repeatGroups.set(key, list);
    for (const entry of list) involvedOrderIds.add(entry.amazonOrderId);
  }

  if (involvedOrderIds.size === 0) {
    return new Map();
  }

  const { data: itemRows, error: itemError } = await supabase
    .from("amazon_sp_order_items")
    .select("amazon_order_id, title, item_price_amount, promotion_discount_amount")
    .eq("seller_id", sellerId)
    .in("amazon_order_id", Array.from(involvedOrderIds));

  if (itemError) {
    logSafeAmazonSpError("Could not load order items for repeat-customer address history.", itemError);
  }

  const revenueByOrderId = new Map<string, number>();
  const titlesByOrderId = new Map<string, string[]>();
  for (const item of (itemRows ?? []) as Array<Pick<AmazonSpOrderItemRow, "amazon_order_id" | "title" | "item_price_amount" | "promotion_discount_amount">>) {
    const price = toNumberOrNull(item.item_price_amount) ?? 0;
    const promo = toNumberOrNull(item.promotion_discount_amount) ?? 0;
    revenueByOrderId.set(item.amazon_order_id, roundTwo((revenueByOrderId.get(item.amazon_order_id) ?? 0) + (price - promo)));
    const title = cleanText(item.title);
    if (title) {
      const titles = titlesByOrderId.get(item.amazon_order_id) ?? [];
      if (!titles.includes(title)) titles.push(title);
      titlesByOrderId.set(item.amazon_order_id, titles);
    }
  }

  const summaryByOrderId = new Map<string, { amazonOrderId: string; purchaseDate: string | null; orderRevenue: number; productSummary: string | null }>();
  for (const orderId of involvedOrderIds) {
    const entry = rows.find((row) => row.amazon_order_id === orderId);
    const titles = titlesByOrderId.get(orderId) ?? [];
    summaryByOrderId.set(orderId, {
      amazonOrderId: orderId,
      purchaseDate: entry?.purchase_date ?? null,
      orderRevenue: revenueByOrderId.get(orderId) ?? 0,
      productSummary: titles.length > 0 ? titles.slice(0, 3).join(", ") + (titles.length > 3 ? ", …" : "") : null
    });
  }

  const result = new Map<string, {
    shipToOrderCount: number;
    otherOrders: Array<{ amazonOrderId: string; purchaseDate: string | null; orderRevenue: number; productSummary: string | null }>;
  }>();

  for (const [key, list] of repeatGroups.entries()) {
    const sorted = [...list].sort((a, b) => (b.purchaseDate ?? "").localeCompare(a.purchaseDate ?? ""));
    const enriched = sorted
      .map((entry) => summaryByOrderId.get(entry.amazonOrderId))
      .filter((entry): entry is { amazonOrderId: string; purchaseDate: string | null; orderRevenue: number; productSummary: string | null } => Boolean(entry));
    result.set(key, { shipToOrderCount: list.length, otherOrders: enriched });
  }

  return result;
}

function buildFeeBreakdown(economics: SafeProductEconomicsRow, multiplier: number): OrderEconomicsFeeBreakdown {
  const round = (value: number) => Math.round(value * multiplier * 100) / 100;
  return {
    landedCost: round(economics.landedCost),
    referralFee: round(economics.referralFee),
    closingFee: round(economics.closingFee),
    shippingFee: round(economics.shippingFee),
    pickAndPackFee: round(economics.pickAndPackFee),
    storageFee: round(economics.storageFee),
    gstOnAmazonFees: round(economics.gstOnAmazonFees),
    returnReservePerUnit: round(economics.returnReservePerUnit)
  };
}

// Images come from Product Passports (backed by the real Amazon Listings
// Items API, which syncAmazonSpListingAttributes already pulls in the
// background), not from amazon_sp_listings — that table is populated from
// Amazon's GET_MERCHANT_LISTINGS_ALL_DATA flat-file report, which has no
// image column at all, so joining against it always returned nothing.
function buildImageMaps(passports: Array<{ sku: string | null; asin: string | null; mainImageUrl: string | null; imageUrl: string | null; imageUrls: unknown[] }>): {
  bySku: Map<string, string>;
  byAsin: Map<string, string>;
} {
  const bySku = new Map<string, string>();
  const byAsin = new Map<string, string>();

  for (const passport of passports) {
    const firstFromList = Array.isArray(passport.imageUrls)
      ? passport.imageUrls.find((value): value is string => typeof value === "string" && value.trim().length > 0)
      : undefined;
    const image = passport.mainImageUrl ?? passport.imageUrl ?? firstFromList ?? null;
    if (!image) continue;
    const skuKey = normalizeKey(passport.sku);
    const asinKey = normalizeKey(passport.asin);
    if (skuKey && !bySku.has(skuKey)) bySku.set(skuKey, image);
    if (asinKey && !byAsin.has(asinKey)) byAsin.set(asinKey, image);
  }

  return { bySku, byAsin };
}

function buildEconomicsMaps(rows: SafeProductEconomicsRow[]): {
  bySku: Map<string, SafeProductEconomicsRow>;
  byAsin: Map<string, SafeProductEconomicsRow>;
} {
  const bySku = new Map<string, SafeProductEconomicsRow>();
  const byAsin = new Map<string, SafeProductEconomicsRow>();

  for (const row of rows) {
    const skuKey = normalizeKey(row.sku);
    const asinKey = normalizeKey(row.asin);
    if (skuKey && !bySku.has(skuKey)) bySku.set(skuKey, row);
    if (asinKey && !byAsin.has(asinKey)) byAsin.set(asinKey, row);
  }

  return { bySku, byAsin };
}

export async function getOrderEconomics(input: {
  sellerId: string;
  startDate: string;
  endDate: string;
}): Promise<OrderEconomicsResponse> {
  const sellerId = cleanText(input.sellerId) ?? "default";
  const { startDate, endDate } = input;

  const [{ orders, itemsByOrderId }, economicsRows, adMetrics, passports, addressHistory, adSpendDataAvailableFrom] = await Promise.all([
    loadOrdersAndItems(sellerId, startDate, endDate),
    listProductEconomics(sellerId),
    listAdvertisedProductMetricsForDateRange({ sellerId, startDate, endDate }),
    listProductPassports({ sellerId, limit: 500 }).catch(() => []),
    loadShipToAddressHistory(sellerId).catch(() => new Map<string, ShipToAddressHistoryEntry>()),
    getEarliestAdvertisedProductMetricDate(sellerId).catch(() => null)
  ]);

  const dynamicCaveats = [...CAVEATS];
  if (adSpendDataAvailableFrom && startDate < adSpendDataAvailableFrom) {
    dynamicCaveats.push(
      `Real per-product ad spend data only exists from ${adSpendDataAvailableFrom} onward — orders before that date show ₹0 ad spend because this app wasn't collecting that data yet, not because there was none. Revenue and cost figures for those older orders are still real.`
    );
  }

  const emptySummary: OrderEconomicsSummary = {
    ordersConsidered: 0,
    cancelledOrdersExcluded: 0,
    totalRevenue: 0,
    totalNonAdCost: 0,
    totalAdSpend: 0,
    totalEstimatedProfit: 0,
    profitableOrderCount: 0,
    lossOrderCount: 0,
    breakevenOrderCount: 0,
    needsCostDataOrderCount: 0,
    zeroConversionAdSpend: 0,
    zeroConversionAsinDateCount: 0,
    unallocatedAdSpend: 0,
    cancellationCharges: 0,
    netProfit: 0,
    actualOrderCount: 0,
    estimatedOrderCount: 0
  };

  if (orders.length === 0) {
    return {
      dateRange: { startDate, endDate },
      summary: emptySummary,
      orders: [],
      topLossProducts: [],
      topProfitProducts: [],
      productsNeedingCostData: [],
      caveats: dynamicCaveats
    };
  }

  const settlementsByOrderId = await loadSettlementsByOrderId(sellerId, orders.map((order) => order.amazon_order_id));

  const { bySku: economicsBySku, byAsin: economicsByAsin } = buildEconomicsMaps(economicsRows);
  const { bySku: imageBySku, byAsin: imageByAsin } = buildImageMaps(passports);

  // Sum real ad cost per ASIN per day, pooled across every campaign/ad group
  // that advertised it that day.
  const adCostByAsinDate = new Map<string, number>();
  for (const metric of adMetrics) {
    const asinKey = normalizeKey(metric.advertisedAsin);
    if (!asinKey) continue;
    const key = `${asinKey}|${metric.reportDate}`;
    adCostByAsinDate.set(key, roundTwo((adCostByAsinDate.get(key) ?? 0) + metric.cost));
  }

  // Sum real units sold per ASIN per day (non-cancelled orders only), used
  // as the allocation denominator for that day's pooled ad spend.
  const qtyByAsinDate = new Map<string, number>();
  for (const order of orders) {
    if (isCancelledStatus(order.order_status)) continue;
    const dateKey = toDateKey(order.purchase_date);
    if (!dateKey) continue;
    const items = itemsByOrderId.get(order.amazon_order_id) ?? [];
    for (const item of items) {
      const asinKey = normalizeKey(item.asin);
      if (!asinKey) continue;
      const qty = toNumberOrNull(item.quantity_ordered) ?? 1;
      const key = `${asinKey}|${dateKey}`;
      qtyByAsinDate.set(key, (qtyByAsinDate.get(key) ?? 0) + Math.max(qty, 1));
    }
  }

  const orderRows: OrderEconomicsOrderRow[] = [];
  let cancelledOrdersExcluded = 0;
  let cancellationCharges = 0;

  for (const order of orders) {
    if (isCancelledStatus(order.order_status)) {
      cancelledOrdersExcluded += 1;
      const lines = settlementsByOrderId.get(order.amazon_order_id);
      if (lines) cancellationCharges = roundTwo(cancellationCharges + summariseSettlement(lines).cancellationCharge);
      continue;
    }

    const dateKey = toDateKey(order.purchase_date);
    const items = itemsByOrderId.get(order.amazon_order_id) ?? [];
    const settlementLines = settlementsByOrderId.get(order.amazon_order_id);
    const settlement = settlementLines ? summariseSettlement(settlementLines) : null;
    const orderItemTotal = items.reduce((sum, item) => sum + (toNumberOrNull(item.item_price_amount) ?? 0), 0);
    // Settled means Amazon has posted the sale, or it charged shipping on an order that sold nothing.
    const isSettled = Boolean(settlement && (settlement.hasSale || (settlement.hasShippingCharge && orderItemTotal === 0)));
    const totalUnits = items.reduce((sum, item) => sum + Math.max(toNumberOrNull(item.quantity_ordered) ?? 1, 1), 0);
    const returning = isReturnStatus(order.order_status);
    // Goods on their way back will be refunded, even if Amazon has already paid for the sale.
    const refundDue = returning && Boolean(settlement?.hasSale) && !settlement?.refunded;
    const basis: OrderEconomicsBasis = isSettled && !refundDue ? "ACTUAL" : returning ? "RETURN_IN_PROGRESS" : "ESTIMATE";
    const lines: OrderEconomicsLine[] = items.map((item) => {
      const asin = cleanText(item.asin);
      const sku = cleanText(item.sku);
      const asinKey = normalizeKey(asin);
      const skuKey = normalizeKey(sku);
      const quantityOrdered = Math.max(toNumberOrNull(item.quantity_ordered) ?? 1, 1);
      const itemRevenueRaw = toNumberOrNull(item.item_price_amount) ?? 0;
      const promotionDiscount = toNumberOrNull(item.promotion_discount_amount) ?? 0;
      const itemTax = toNumberOrNull(item.item_tax_amount) ?? 0;
      const itemRevenue = roundTwo(itemRevenueRaw - promotionDiscount);
      const unitRevenue = roundTwo(itemRevenue / quantityOrdered);

      const economics = (skuKey ? economicsBySku.get(skuKey) : undefined) ?? (asinKey ? economicsByAsin.get(asinKey) : undefined) ?? null;
      const hasUsableCostData = Boolean(economics) && economics!.profitDataStatus === "AVAILABLE";
      const nonAdCostPerUnit = hasUsableCostData ? economics!.nonAdCost : null;
      const nonAdCostTotal = nonAdCostPerUnit !== null ? roundTwo(nonAdCostPerUnit * quantityOrdered) : null;
      const feeBreakdownPerUnit = hasUsableCostData ? buildFeeBreakdown(economics!, 1) : null;
      const feeBreakdownTotal = hasUsableCostData ? buildFeeBreakdown(economics!, quantityOrdered) : null;
      const imageUrl = (skuKey ? imageBySku.get(skuKey) : undefined) ?? (asinKey ? imageByAsin.get(asinKey) : undefined) ?? null;

      const asinDateKey = asinKey && dateKey ? `${asinKey}|${dateKey}` : null;
      const dayAdCost = asinDateKey ? adCostByAsinDate.get(asinDateKey) ?? 0 : 0;
      const dayQty = asinDateKey ? qtyByAsinDate.get(asinDateKey) ?? 0 : 0;
      const allocatedAdSpend = dayAdCost > 0 && dayQty > 0 ? roundTwo(dayAdCost * (quantityOrdered / dayQty)) : 0;

      // F3. profitBeforeAds is null when this product has no saved cost.
      const share = orderItemTotal > 0 ? itemRevenueRaw / orderItemTotal : quantityOrdered / Math.max(totalUnits, 1);
      let profitBeforeAds: number | null = null;
      let actualBreakdown: Array<{ label: string; amount: number }> | null = null;
      if (hasUsableCostData) {
        const costs = economics!;
        if (basis === "ACTUAL") {
          const sold = settlement!.keptSaleExGst > 0.5;
          const goods = goodsCost(costs, quantityOrdered, sold);
          profitBeforeAds = roundTwo(settlement!.amazonNet * share - goods);
          actualBreakdown = actualBreakdownRows(settlement!, share, goods);
        } else if (basis === "RETURN_IN_PROGRESS") {
          profitBeforeAds = roundTwo(-(costs.shippingFee * quantityOrdered) - goodsCost(costs, quantityOrdered, false));
        } else if (itemRevenue <= 0) {
          // Amazon has not given a price yet, so there is nothing to work out.
          profitBeforeAds = 0;
        } else {
          // Fees without GST (it is a credit) plus packaging and the return reserve.
          const feesAndReserve = (costs.nonAdCost - costs.gstOnAmazonFees) * quantityOrdered;
          profitBeforeAds = roundTwo(netRevenueExGst(itemRevenue, itemTax) - feesAndReserve - costs.packagingCost * quantityOrdered);
        }
      }
      // Everything between the price the buyer paid and the profit, apart from ads.
      const allCostsExceptAds = profitBeforeAds !== null ? roundTwo(itemRevenue - profitBeforeAds) : null;
      const estimatedProfit = profitBeforeAds !== null ? roundTwo(profitBeforeAds - allocatedAdSpend) : null;

      const missingCostDataReason = hasUsableCostData
        ? null
        : economics
          ? economics.reason
          : "No saved cost data for this SKU yet in Product Economics.";

      return {
        amazonOrderId: order.amazon_order_id,
        orderItemId: item.order_item_id,
        sku,
        asin,
        productName: cleanText(item.title) ?? economics?.productName ?? null,
        imageUrl,
        purchaseDate: order.purchase_date,
        quantityOrdered,
        itemRevenue,
        itemTax,
        promotionDiscount,
        unitRevenue,
        nonAdCostPerUnit,
        nonAdCostTotal: allCostsExceptAds,
        feeBreakdownPerUnit: basis === "ESTIMATE" ? feeBreakdownPerUnit : null,
        feeBreakdownTotal: basis === "ESTIMATE" ? feeBreakdownTotal : null,
        actualBreakdown,
        allocatedAdSpend,
        hasAdSpendDataForAsinDate: dayAdCost > 0,
        estimatedProfit,
        profitStatus: classifyProfitStatus(estimatedProfit),
        missingCostDataReason
      };
    });

    const orderRevenue = roundTwo(lines.reduce((sum, line) => sum + line.itemRevenue, 0));
    const orderAdSpend = roundTwo(lines.reduce((sum, line) => sum + line.allocatedAdSpend, 0));
    const hasAllCostData = lines.length > 0 && lines.every((line) => line.nonAdCostTotal !== null);
    const orderNonAdCost = hasAllCostData ? roundTwo(lines.reduce((sum, line) => sum + (line.nonAdCostTotal ?? 0), 0)) : null;
    const orderEstimatedProfit = hasAllCostData ? roundTwo(orderRevenue - (orderNonAdCost ?? 0) - orderAdSpend) : null;
    const shipToInfo = extractShipToInfo(order.raw_payload);
    const addressKey = shipToAddressKey(shipToInfo);
    const addressEntry = addressKey ? addressHistory.get(addressKey) : undefined;
    const otherOrdersAtAddress = addressEntry
      ? addressEntry.otherOrders.filter((entry) => entry.amazonOrderId !== order.amazon_order_id)
      : [];

    orderRows.push({
      amazonOrderId: order.amazon_order_id,
      purchaseDate: order.purchase_date,
      orderStatus: order.order_status,
      fulfillmentChannel: order.fulfillment_channel,
      salesChannel: order.sales_channel,
      ...shipToInfo,
      isCancelled: false,
      profitBasis: basis,
      lines,
      orderRevenue,
      orderNonAdCost,
      orderAdSpend,
      orderEstimatedProfit,
      profitStatus: classifyProfitStatus(orderEstimatedProfit),
      isRepeatShipTo: otherOrdersAtAddress.length > 0,
      shipToOrderCount: addressEntry?.shipToOrderCount ?? (shipToInfo.shipToCity || shipToInfo.shipToState ? 1 : 0),
      otherOrdersAtAddress
    });
  }

  // Ad spend that landed on an ASIN/day with zero real orders for that
  // product that day — this is spend the founder is directly asking to see
  // ("I spend on the whole day but don't get sales, and can't find why").
  let zeroConversionAdSpend = 0;
  let zeroConversionAsinDateCount = 0;
  for (const [key, cost] of adCostByAsinDate.entries()) {
    const qty = qtyByAsinDate.get(key) ?? 0;
    if (qty === 0 && cost > 0) {
      zeroConversionAdSpend = roundTwo(zeroConversionAdSpend + cost);
      zeroConversionAsinDateCount += 1;
    }
  }

  // F4. Ad money that is not already inside an order's profit still has to be paid.
  const totalAdCost = roundTwo(Array.from(adCostByAsinDate.values()).reduce((sum, cost) => sum + cost, 0));
  const adInsideProfit = orderRows.reduce((sum, order) => sum + (order.orderEstimatedProfit !== null ? order.orderAdSpend : 0), 0);
  const unallocatedAdSpend = roundTwo(Math.max(totalAdCost - adInsideProfit, 0));
  const orderProfitTotal = roundTwo(orderRows.reduce((sum, order) => sum + (order.orderEstimatedProfit ?? 0), 0));

  const summary: OrderEconomicsSummary = {
    unallocatedAdSpend,
    cancellationCharges,
    netProfit: roundTwo(orderProfitTotal - unallocatedAdSpend - cancellationCharges),
    actualOrderCount: orderRows.filter((order) => order.profitBasis === "ACTUAL" && order.orderEstimatedProfit !== null).length,
    estimatedOrderCount: orderRows.filter((order) => order.profitBasis !== "ACTUAL" && order.orderEstimatedProfit !== null).length,
    ordersConsidered: orderRows.length,
    cancelledOrdersExcluded,
    totalRevenue: roundTwo(orderRows.reduce((sum, order) => sum + order.orderRevenue, 0)),
    totalNonAdCost: roundTwo(orderRows.reduce((sum, order) => sum + (order.orderNonAdCost ?? 0), 0)),
    totalAdSpend: roundTwo(orderRows.reduce((sum, order) => sum + order.orderAdSpend, 0)),
    totalEstimatedProfit: orderProfitTotal,
    profitableOrderCount: orderRows.filter((order) => order.profitStatus === "PROFIT").length,
    lossOrderCount: orderRows.filter((order) => order.profitStatus === "LOSS").length,
    breakevenOrderCount: orderRows.filter((order) => order.profitStatus === "BREAKEVEN").length,
    needsCostDataOrderCount: orderRows.filter((order) => order.profitStatus === "NEEDS_COST_DATA").length,
    zeroConversionAdSpend,
    zeroConversionAsinDateCount
  };

  // Product-level rollups, built from every line across every order.
  const rollupByKey = new Map<string, OrderEconomicsProductRollup>();
  const needsCostDataByKey = new Map<string, { sku: string | null; asin: string | null; productName: string | null; orderIds: Set<string> }>();

  for (const order of orderRows) {
    for (const line of order.lines) {
      const key = normalizeKey(line.sku) ?? normalizeKey(line.asin) ?? "unknown";

      if (line.profitStatus === "NEEDS_COST_DATA") {
        const entry = needsCostDataByKey.get(key) ?? {
          sku: line.sku,
          asin: line.asin,
          productName: line.productName,
          orderIds: new Set<string>()
        };
        entry.orderIds.add(order.amazonOrderId);
        needsCostDataByKey.set(key, entry);
        continue;
      }

      const rollup = rollupByKey.get(key) ?? {
        sku: line.sku,
        asin: line.asin,
        productName: line.productName,
        orderCount: 0,
        unitsSold: 0,
        totalRevenue: 0,
        totalNonAdCost: 0,
        totalAdSpend: 0,
        totalEstimatedProfit: 0
      };

      rollup.orderCount += 1;
      rollup.unitsSold += line.quantityOrdered;
      rollup.totalRevenue = roundTwo(rollup.totalRevenue + line.itemRevenue);
      rollup.totalNonAdCost = roundTwo(rollup.totalNonAdCost + (line.nonAdCostTotal ?? 0));
      rollup.totalAdSpend = roundTwo(rollup.totalAdSpend + line.allocatedAdSpend);
      rollup.totalEstimatedProfit = roundTwo(rollup.totalEstimatedProfit + (line.estimatedProfit ?? 0));
      rollupByKey.set(key, rollup);
    }
  }

  const rollups = Array.from(rollupByKey.values());
  const topLossProducts = [...rollups]
    .filter((row) => row.totalEstimatedProfit < -BREAKEVEN_TOLERANCE_RUPEES)
    .sort((a, b) => a.totalEstimatedProfit - b.totalEstimatedProfit)
    .slice(0, 10);
  const topProfitProducts = [...rollups]
    .filter((row) => row.totalEstimatedProfit > BREAKEVEN_TOLERANCE_RUPEES)
    .sort((a, b) => b.totalEstimatedProfit - a.totalEstimatedProfit)
    .slice(0, 10);

  const productsNeedingCostData = Array.from(needsCostDataByKey.values())
    .map((entry) => ({
      sku: entry.sku,
      asin: entry.asin,
      productName: entry.productName,
      orderCount: entry.orderIds.size
    }))
    .sort((a, b) => b.orderCount - a.orderCount);

  return {
    dateRange: { startDate, endDate },
    summary,
    orders: orderRows,
    topLossProducts,
    topProfitProducts,
    productsNeedingCostData,
    caveats: dynamicCaveats
  };
}

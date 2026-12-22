import { supabase } from "../../db/supabase";
import { FORMULA_REGISTRY } from "../formulas/formula-registry";
import { getCancelRate } from "../money/money.service";
import { getOrderEconomics } from "../order-economics/order-economics.service";
import { ASSUMPTIONS, countReturns, decide, Proposal, ReturnRow } from "./decide-math";
import { getScorecard } from "./scorecard.service";
import { getWinRates } from "../loop/loop-history";

const WINDOW_DAYS = 30;
const RETURN_DAYS = 90;
// Visit reports older than this are too stale to decide from.
const STALE_AFTER_DAYS = 5;

const isoDay = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);

export type ProductDecision = Proposal & { asin: string; sku: string | null; productName: string | null };

export async function getDecisions(sellerId: string) {
  const [card, cancel, listingsRes, returnsRes, orders] = await Promise.all([
    getScorecard(sellerId, WINDOW_DAYS),
    getCancelRate(sellerId, WINDOW_DAYS),
    supabase.from("amazon_sp_listings").select("sku, asin, quantity, listing_status").eq("seller_id", sellerId).limit(5000),
    supabase.from("amazon_sp_returns").select("asin, quantity, amazon_order_id").eq("seller_id", sellerId).gte("return_date", isoDay(RETURN_DAYS)).limit(5000),
    getOrderEconomics({ sellerId, startDate: isoDay(RETURN_DAYS), endDate: isoDay(0) })
  ]);
  if (listingsRes.error || returnsRes.error) throw new Error("Could not load stock and returns.");

  const listings = (listingsRes.data ?? []) as Array<{ sku: string; asin: string | null; quantity: number | null; listing_status: string | null }>;
  const shipped = new Map<string, number>();
  const shippedOrders = new Set<string>();
  for (const order of orders.orders) {
    if (order.isCancelled) continue;
    for (const line of order.lines) {
      if (!line.asin) continue;
      shipped.set(line.asin, (shipped.get(line.asin) ?? 0) + line.quantityOrdered);
      shippedOrders.add(`${order.amazonOrderId}|${line.asin}`);
    }
  }
  const winRates = await getWinRates(sellerId);
  const returned = countReturns((returnsRes.data ?? []) as ReturnRow[], shippedOrders);

  const stale = !card.lastVisitDay || card.lastVisitDay < isoDay(STALE_AFTER_DAYS);
  const proposals: ProductDecision[] = [];
  let noChange = 0;
  if (!stale) {
    for (const p of card.products) {
      // Stock of the exact SKU; a product with no matching listing has unknown stock.
      const listing = listings.find((l) => l.sku === p.sku) ?? listings.find((l) => l.asin === p.asin);
      const found = decide({
        days: card.days, daysWithVisits: card.daysWithVisits,
        visits: p.visits, units: p.units, allUnits: p.allUnits,
        impressions: p.impressions, clicks: p.clicks, adOrders: p.adOrders, adSpend: p.adSpend, adSales: p.adSales,
        profitBeforeAds: p.profitBeforeAds, breakEvenAcos: p.breakEvenAcos, safeBid: p.safeBid?.bid ?? null, paidPerClick: p.paidPerClick,
        stock: listing && /active/i.test(listing.listing_status ?? "") ? listing.quantity : null,
        shippedUnits: shipped.get(p.asin) ?? 0, returnedUnits: returned.get(p.asin) ?? 0,
        winRates
      });
      if (found.length === 0) noChange += 1;
      for (const proposal of found) proposals.push({ asin: p.asin, sku: p.sku, productName: p.productName, ...proposal });
    }
  }
  // Money at stake first, then stock, then the small tasks.
  const rank = (p: ProductDecision) => (p.expectedValue ?? 0) + (p.kind === "STOCK" ? 1e9 : 0);
  proposals.sort((a, b) => rank(b) - rank(a));

  return { days: card.days, stale, lastVisitDay: card.lastVisitDay, cancel, noChange, proposals, assumptions: ASSUMPTIONS, formulas: FORMULA_REGISTRY };
}

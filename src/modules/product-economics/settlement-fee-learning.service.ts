import { supabase } from "../../db/supabase";
import { env } from "../../config/env";

// Learns a product's real Easy Ship shipping fee from Amazon settlement lines (amazon_sp_settlements),
// so the calculator can use what Amazon actually charged instead of a guess.
//
// Safe by default: the calculator only uses these numbers when SETTLEMENT_FEE_LEARNING=on.
// With it off (shadow mode) nothing in the calculation changes; use getLearnedSettlementFees()
// to see what would be used.

export type LearnedSettlementFees = {
  sku: string;
  cleanOrderCount: number;
  // Easy Ship charge per order, before GST (GST is added separately by the calculator).
  shippingFeeExGst: number;
  // Observed range, so a wide spread is visible instead of hidden.
  shippingFeeMin: number;
  shippingFeeMax: number;
};

const MIN_CLEAN_ORDERS = 3;

export function isSettlementFeeLearningOn(): boolean {
  return (env.SETTLEMENT_FEE_LEARNING ?? "").trim().toLowerCase() === "on";
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

type SettlementRow = {
  amazon_order_id: string | null;
  sku: string | null;
  transaction_type: string | null;
  amount_description: string | null;
  amount: number | string | null;
  quantity_purchased: number | null;
};

export async function getLearnedSettlementFees(
  sellerId: string,
  sku: string | null | undefined
): Promise<LearnedSettlementFees | null> {
  const cleanSku = (sku ?? "").trim();
  if (!cleanSku) return null;

  // 1. Orders that carry this SKU.
  const { data: skuRows, error: skuError } = await supabase
    .from("amazon_sp_settlements")
    .select("amazon_order_id")
    .eq("seller_id", sellerId)
    .eq("sku", cleanSku)
    .not("amazon_order_id", "is", null)
    .limit(1000);
  if (skuError || !skuRows?.length) return null;

  const orderIds = Array.from(new Set(skuRows.map((row) => String(row.amazon_order_id))));

  // 2. Every row of those orders (shipping rows carry no SKU, so they must be joined by order id).
  const { data: rows, error } = await supabase
    .from("amazon_sp_settlements")
    .select("amazon_order_id, sku, transaction_type, amount_description, amount, quantity_purchased")
    .eq("seller_id", sellerId)
    .in("amazon_order_id", orderIds)
    .limit(5000);
  if (error || !rows?.length) return null;

  const byOrder = new Map<string, SettlementRow[]>();
  for (const row of rows as SettlementRow[]) {
    const id = row.amazon_order_id ?? "";
    if (!id) continue;
    const list = byOrder.get(id) ?? [];
    list.push(row);
    byOrder.set(id, list);
  }

  const shippingPerCleanOrder: number[] = [];
  for (const orderRows of byOrder.values()) {
    // Clean = no refund or cancellation on the order, so the shipping charge is a normal one.
    const isClean = !orderRows.some(
      (row) => row.transaction_type === "Refund" || row.transaction_type === "Cancellation"
    );
    if (!isClean) continue;

    // Easy Ship is charged once per order, so learn only from single-unit orders: the calculator
    // works per unit and a multi-unit order would hide the true per-unit shipping fee.
    const units = orderRows
      .filter((row) => row.transaction_type === "Order" && row.amount_description === "Principal")
      .reduce((sum, row) => sum + Number(row.quantity_purchased ?? 0), 0);
    if (units !== 1) continue;

    const shipping = orderRows
      .filter((row) => row.amount_description === "Amazon Easy Ship Charges")
      .reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    // Amazon posts charges as negatives; skip orders where no shipping charge has posted yet.
    if (shipping < 0) shippingPerCleanOrder.push(-shipping);
  }

  if (shippingPerCleanOrder.length < MIN_CLEAN_ORDERS) return null;

  return {
    sku: cleanSku,
    cleanOrderCount: shippingPerCleanOrder.length,
    shippingFeeExGst: roundTwo(median(shippingPerCleanOrder)),
    shippingFeeMin: roundTwo(Math.min(...shippingPerCleanOrder)),
    shippingFeeMax: roundTwo(Math.max(...shippingPerCleanOrder))
  };
}

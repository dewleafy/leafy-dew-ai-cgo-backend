// Price change flow for approved products: propose -> owner approves -> send to Amazon -> undo if needed.
// Every step re-checks the safety limits. Nothing reaches Amazon unless the price send gates are on
// (see price-live-execution.service.ts): switch on, SKU on the allowlist, and the row APPROVED.
import { supabase } from "../../db/supabase";
import { listProductEconomics } from "../product-economics/product-economics.service";
import { ProductEconomicsInput } from "../product-economics/product-economics.types";
import { buildPriceChangeProposal } from "../price-ad-guard/price-change-proposal";
import { sendPriceChange } from "./price-live-execution.service";

type SafeRow = Record<string, unknown> & { sku: string };

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function inputFromRow(row: SafeRow): ProductEconomicsInput {
  return {
    sellerId: "default",
    sku: row.sku,
    sellingPrice: num(row.sellingPrice),
    landedCost: num(row.landedCost),
    packagingCost: num(row.packagingCost),
    shippingFeeEstimate: num(row.shippingFeeEstimate),
    fulfillmentType: (row.fulfillmentType as string) ?? "easy_ship",
    weightKg: num(row.weightKg),
    otherFees: num(row.otherCostPerUnit),
    returnRecoverable: true
  } as unknown as ProductEconomicsInput;
}

async function changesTodayFor(sellerId: string, sku: string): Promise<number> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const { count, error } = await supabase
    .from("action_ledger")
    .select("id", { count: "exact", head: true })
    .eq("seller_id", sellerId)
    .eq("action_type", "PRICE_CHANGE")
    .eq("sku", sku)
    .eq("approval_status", "APPROVED")
    .gte("approved_at", start.toISOString());
  if (error) throw new Error("Could not check today's price changes.");
  return count ?? 0;
}

export async function proposePriceChange(input: { sellerId: string; sku: string; proposedPrice: number }) {
  const rows = (await listProductEconomics(input.sellerId)) as unknown as SafeRow[];
  const row = rows.find((r) => r.sku === input.sku);
  if (!row) throw new Error("This product has no saved cost data, so a price change cannot be checked.");

  const proposal = buildPriceChangeProposal({
    sellerId: input.sellerId,
    sku: input.sku,
    economics: inputFromRow(row),
    currentPrice: num(row.sellingPrice),
    proposedPrice: input.proposedPrice,
    minimumApprovedProfit: num(row.minimumApprovedProfit ?? row.targetProfit),
    changesToday: await changesTodayFor(input.sellerId, input.sku)
  });
  if (!proposal.ok || !proposal.row) return { ok: false as const, reasons: proposal.reasons };

  const inserted = await supabase
    .from("action_ledger")
    .insert({ ...proposal.row, seller_id: input.sellerId, title: proposal.row.title })
    .select("id")
    .single<{ id: string }>();
  if (inserted.error || !inserted.data) throw new Error("Could not save the price change for approval.");
  return { ok: true as const, actionId: inserted.data.id, message: proposal.row.title };
}

async function loadPriceAction(sellerId: string, actionId: string) {
  const { data, error } = await supabase
    .from("action_ledger")
    .select("id, sku, action_type, approval_status, payload, rollback_snapshot, state")
    .eq("seller_id", sellerId)
    .eq("id", actionId)
    .maybeSingle<{ id: string; sku: string; action_type: string; approval_status: string; payload: { proposedPrice: number; currentPrice: number }; rollback_snapshot: { price: number } | null; state: string }>();
  if (error || !data) throw new Error("That price change was not found.");
  if (data.action_type !== "PRICE_CHANGE") throw new Error("That item is not a price change.");
  return data;
}

export async function approvePriceChange(input: { sellerId: string; actionId: string }) {
  const action = await loadPriceAction(input.sellerId, input.actionId);
  if (action.approval_status !== "PENDING") throw new Error("This price change is already decided.");
  const approved = await supabase
    .from("action_ledger")
    .update({ approval_status: "APPROVED", state: "APPROVED", approved_at: new Date().toISOString(), approved_by: "founder", updated_at: new Date().toISOString() })
    .eq("id", action.id)
    .eq("approval_status", "PENDING");
  if (approved.error) throw new Error("Could not record the approval.");

  try {
    const message = await sendPriceChange({ sellerId: input.sellerId, sku: action.sku, newPrice: action.payload.proposedPrice, approvalStatus: "APPROVED", action: "CHANGE" });
    await supabase.from("action_ledger").update({ state: "SENT", updated_at: new Date().toISOString() }).eq("id", action.id);
    return { ok: true as const, message };
  } catch (error) {
    await supabase.from("action_ledger").update({ state: "FAILED", approval_note: error instanceof Error ? error.message : "Send failed", updated_at: new Date().toISOString() }).eq("id", action.id);
    throw error;
  }
}

export async function undoPriceChange(input: { sellerId: string; actionId: string }) {
  const action = await loadPriceAction(input.sellerId, input.actionId);
  if (action.state !== "SENT") throw new Error("Only a price change that was sent can be undone.");
  const oldPrice = Number(action.rollback_snapshot?.price ?? 0);
  if (!(oldPrice > 0)) throw new Error("The old price was not saved, so this cannot be undone.");
  const message = await sendPriceChange({ sellerId: input.sellerId, sku: action.sku, newPrice: oldPrice, approvalStatus: "APPROVED", action: "UNDO" });
  await supabase.from("action_ledger").update({ state: "UNDONE", updated_at: new Date().toISOString() }).eq("id", action.id);
  return { ok: true as const, message };
}

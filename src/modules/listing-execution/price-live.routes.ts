import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { supabase } from "../../db/supabase";
import { approvePriceChange, proposePriceChange, undoPriceChange } from "./price-live-actions.service";

export const priceLiveRouter = Router();

function sellerOf(req: Request): string {
  const value = (req.body?.sellerId ?? req.query.sellerId ?? "default") as string;
  return typeof value === "string" && value.trim() ? value.trim() : "default";
}

function fail(res: Response, error: unknown) {
  res.status(400).json({ ok: false, message: error instanceof Error ? error.message : "Price change failed." });
}

priceLiveRouter.post("/propose", asyncHandler(async (req: Request, res: Response) => {
  try {
    const sku = String(req.body?.sku ?? "").trim();
    const proposedPrice = Number(req.body?.proposedPrice);
    if (!sku) throw new Error("A SKU is required.");
    res.json(await proposePriceChange({ sellerId: sellerOf(req), sku, proposedPrice }));
  } catch (error) { fail(res, error); }
}));

priceLiveRouter.post("/approve", asyncHandler(async (req: Request, res: Response) => {
  try {
    res.json(await approvePriceChange({ sellerId: sellerOf(req), actionId: String(req.body?.actionId ?? "") }));
  } catch (error) { fail(res, error); }
}));

priceLiveRouter.post("/undo", asyncHandler(async (req: Request, res: Response) => {
  try {
    res.json(await undoPriceChange({ sellerId: sellerOf(req), actionId: String(req.body?.actionId ?? "") }));
  } catch (error) { fail(res, error); }
}));

// Price changes for the approval list (newest first). Read only.
priceLiveRouter.get("/pending", asyncHandler(async (req: Request, res: Response) => {
  const { data, error } = await supabase
    .from("action_ledger")
    .select("id, sku, title, state, approval_status, payload, rollback_snapshot, created_at")
    .eq("seller_id", sellerOf(req))
    .eq("action_type", "PRICE_CHANGE")
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) {
    res.status(500).json({ ok: false, message: "Could not load price changes." });
    return;
  }
  res.json({ ok: true, rows: data ?? [] });
}));

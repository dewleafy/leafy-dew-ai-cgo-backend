import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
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

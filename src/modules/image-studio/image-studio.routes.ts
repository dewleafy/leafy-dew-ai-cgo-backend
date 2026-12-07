import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { auditProductImages, getProductImageAudit } from "./image-studio.service";
import { compareCompetitorImages, getCompetitorImageStatus } from "./competitor-images";

export const imageStudioRouter = Router();
const seller = (req: Request) => (typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default");
const skuOf = (req: Request): string => String(req.query.sku ?? (req.body as { sku?: string } | undefined)?.sku ?? "").trim();

imageStudioRouter.get("/audit", asyncHandler(async (req: Request, res: Response) => {
  const sku = skuOf(req);
  if (!sku) { res.status(400).json({ ok: false, message: "sku is required." }); return; }
  res.json({ ok: true, audit: await getProductImageAudit(seller(req), sku) });
}));

imageStudioRouter.post("/audit", asyncHandler(async (req: Request, res: Response) => {
  const sku = skuOf(req);
  if (!sku) { res.status(400).json({ ok: false, message: "sku is required." }); return; }
  try {
    res.json({ ok: true, audit: await auditProductImages(seller(req), sku) });
  } catch (error) {
    res.status(400).json({ ok: false, message: error instanceof Error ? error.message : "Could not audit this product's images." });
  }
}));

imageStudioRouter.get("/competitors", asyncHandler(async (req: Request, res: Response) => {
  const sku = skuOf(req);
  if (!sku) { res.status(400).json({ ok: false, message: "sku is required." }); return; }
  res.json({ ok: true, ...(await getCompetitorImageStatus(seller(req), sku)) });
}));

imageStudioRouter.post("/competitors", asyncHandler(async (req: Request, res: Response) => {
  const sku = skuOf(req);
  if (!sku) { res.status(400).json({ ok: false, message: "sku is required." }); return; }
  try {
    res.json({ ok: true, ...(await compareCompetitorImages(seller(req), sku)) });
  } catch (error) {
    res.status(400).json({ ok: false, message: error instanceof Error ? error.message : "Could not compare competitor pictures." });
  }
}));

import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { auditProductImages, getProductImageAudit } from "./image-studio.service";
import { compareCompetitorImages, getCompetitorImageStatus } from "./competitor-images";
import { createWhiteMainSample, decideSample, listSamples } from "./image-sample";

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

imageStudioRouter.get("/samples", asyncHandler(async (req: Request, res: Response) => {
  const sku = skuOf(req);
  if (!sku) { res.status(400).json({ ok: false, message: "sku is required." }); return; }
  res.json({ ok: true, samples: await listSamples(seller(req), sku) });
}));

imageStudioRouter.post("/samples", asyncHandler(async (req: Request, res: Response) => {
  const sku = skuOf(req);
  if (!sku) { res.status(400).json({ ok: false, message: "sku is required." }); return; }
  const slot = Number((req.body as { slot?: number } | undefined)?.slot);
  res.json({ ok: true, ...(await createWhiteMainSample(seller(req), sku, Number.isInteger(slot) && slot > 0 ? slot : undefined)) });
}));

imageStudioRouter.post("/samples/:id/decision", asyncHandler(async (req: Request, res: Response) => {
  const decision = String((req.body as { decision?: string } | undefined)?.decision ?? "").toUpperCase();
  if (decision !== "APPROVED" && decision !== "REJECTED") { res.status(400).json({ ok: false, message: "decision must be APPROVED or REJECTED." }); return; }
  const done = await decideSample(seller(req), String(req.params.id), decision);
  res.status(done ? 200 : 404).json({ ok: done });
}));

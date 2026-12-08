import { supabase } from "../../db/supabase";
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

// Every product that has pictures on file, so any one can be checked (not only products in recovery plans).
imageStudioRouter.get("/products", asyncHandler(async (req: Request, res: Response) => {
  const sellerId = seller(req);
  const { data: details } = await supabase.from("amazon_listing_details").select("sku, title, image_urls").eq("seller_id", sellerId).limit(1000);
  const { data: listings } = await supabase.from("amazon_sp_listings").select("sku, product_name").eq("seller_id", sellerId).limit(1000);
  const { data: audited } = await supabase.from("image_audit_summaries").select("sku").eq("seller_id", sellerId);
  const names = new Map(((listings ?? []) as Array<{ sku: string; product_name: string | null }>).map((l) => [l.sku, l.product_name]));
  const done = new Set(((audited ?? []) as Array<{ sku: string }>).map((a) => a.sku));
  const products = ((details ?? []) as Array<{ sku: string; title: string | null; image_urls: unknown }>)
    .filter((d) => Array.isArray(d.image_urls) && d.image_urls.length > 0)
    .map((d) => ({ sku: d.sku, name: names.get(d.sku) ?? d.title ?? d.sku, pictures: (d.image_urls as unknown[]).length, checked: done.has(d.sku) }))
    .sort((a, b) => Number(b.checked) - Number(a.checked) || a.name.localeCompare(b.name));
  res.json({ ok: true, products });
}));

// One-glance health of a listing, for the Listings page. Read only.
imageStudioRouter.get("/health", asyncHandler(async (req: Request, res: Response) => {
  const sellerId = seller(req);
  const sku = skuOf(req);
  if (!sku) { res.status(400).json({ ok: false, message: "sku is required." }); return; }
  const { data: d } = await supabase.from("amazon_listing_details").select("completeness_score, error_issue_count, image_count").eq("seller_id", sellerId).eq("sku", sku).maybeSingle<{ completeness_score: number | null; error_issue_count: number | null; image_count: number | null }>();
  const { data: l } = await supabase.from("amazon_sp_listings").select("quantity, price, listing_status").eq("seller_id", sellerId).eq("sku", sku).maybeSingle<{ quantity: number | null; price: number | null; listing_status: unknown }>();
  const { data: r } = await supabase.from("sales_recovery_plans").select("status").eq("seller_id", sellerId).eq("sku", sku).eq("status", "ACTIVE").limit(1);
  res.json({ ok: true, health: { completeness: d?.completeness_score ?? null, errors: d?.error_issue_count ?? null, pictures: d?.image_count ?? null, stock: l?.quantity ?? null, price: l?.price ?? null, inRecovery: (r ?? []).length > 0 } });
}));

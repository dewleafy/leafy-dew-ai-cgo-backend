import { Request, Response } from "express";
import { safeRecordActivityLog } from "../activity-logs/activity-logs.service";
import {
  batchDeleteListingDrafts,
  createActionForListingDraft,
  generateListingDrafts,
  getListingDraftSummary,
  listListingDrafts,
  listListingDraftsForSku
} from "./listing-drafts.service";

function sellerIdFromQuery(req: Request): string {
  return typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
}

function limitFromQuery(req: Request): number {
  const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : 100;
  const limit = Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 100;
  return Math.min(Math.max(limit, 1), 500);
}

function sendDraftError(res: Response, error?: unknown): void {
  if (error instanceof Error && error.message === "DRAFT_NOT_FOUND") {
    res.status(404).json({ ok: false, message: "Listing draft not found." });
    return;
  }

  res.status(503).json({
    ok: false,
    message: "Could not use Listing Draft System. Run listing_drafts.sql in Supabase and check service role access."
  });
}

export async function getListingDraftSummaryRoute(req: Request, res: Response): Promise<void> {
  try {
    res.json(await getListingDraftSummary(sellerIdFromQuery(req)));
  } catch (error) {
    sendDraftError(res, error);
  }
}

export async function listListingDraftsRoute(req: Request, res: Response): Promise<void> {
  const sellerId = sellerIdFromQuery(req);
  try {
    const rows = await listListingDrafts({ sellerId, limit: limitFromQuery(req) });
    res.json({ ok: true, sellerId, count: rows.length, rows });
  } catch (error) {
    sendDraftError(res, error);
  }
}

export async function generateListingDraftsRoute(req: Request, res: Response): Promise<void> {
  const body = (req.body ?? {}) as { sku?: unknown; rewrite?: unknown };
  const sku = typeof body.sku === "string" && body.sku.trim() ? body.sku.trim() : null;
  try {
    res.json(await generateListingDrafts(sellerIdFromQuery(req), { sku, rewrite: body.rewrite === true }));
  } catch (error) {
    sendDraftError(res, error);
  }
}

// Added 2026-10-15 for the Competitor Benchmark Tool's inline listing-draft panel (see
// listListingDraftsForSku in listing-drafts.service.ts).
export async function listListingDraftsForSkuRoute(req: Request, res: Response): Promise<void> {
  const sellerId = sellerIdFromQuery(req);
  const sku = typeof req.query.sku === "string" ? req.query.sku.trim() : "";
  if (!sku) {
    res.status(400).json({ ok: false, message: "sku query parameter is required." });
    return;
  }
  try {
    const rows = await listListingDraftsForSku({ sellerId, sku, limit: limitFromQuery(req) });
    res.json({ ok: true, sellerId, sku, count: rows.length, rows });
  } catch (error) {
    sendDraftError(res, error);
  }
}

export async function batchDeleteListingDraftsRoute(req: Request, res: Response): Promise<void> {
  const body = (req.body ?? {}) as { sellerId?: unknown; ids?: unknown };
  const sellerId = typeof body.sellerId === "string" && body.sellerId.trim() ? body.sellerId.trim() : "default";
  const rawIds = Array.isArray(body.ids) ? body.ids : [];
  const ids = [...new Set(rawIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0))];

  if (!ids.length) {
    res.status(400).json({ ok: false, message: "ids must be a non-empty array of listing draft ids." });
    return;
  }

  if (ids.length > 200) {
    res.status(400).json({ ok: false, message: "Batch delete is limited to 200 ids per request." });
    return;
  }

  try {
    const result = await batchDeleteListingDrafts({ sellerId, ids });

    if (result.deletedCount > 0) {
      await safeRecordActivityLog({
        sellerId: result.sellerId,
        eventType: "LISTING_DRAFT_BATCH_DELETED",
        eventCategory: "LISTING_DRAFT_SYSTEM",
        severity: "WARNING",
        actor: "founder",
        title: "Bulk deleted listing drafts",
        message: `Permanently deleted ${result.deletedCount} listing draft record(s) from the Listing Drafts page.`,
        sourceModule: "listing-drafts",
        metadata: {
          batch: true,
          requestedCount: result.requestedCount,
          deletedCount: result.deletedCount,
          skippedCount: result.skippedCount,
          deletedIds: result.rows.map((row) => row.id)
        }
      });
    }

    res.json({
      ok: true,
      sellerId: result.sellerId,
      requestedCount: result.requestedCount,
      updatedCount: result.deletedCount,
      skippedCount: result.skippedCount,
      rows: result.rows
    });
  } catch (error) {
    sendDraftError(res, error);
  }
}

export async function createListingDraftActionRoute(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || "").trim();
  if (!id) {
    res.status(400).json({ ok: false, message: "Draft id is required." });
    return;
  }

  try {
    const result = await createActionForListingDraft(id);
    res.json({ ok: true, ...result });
  } catch (error) {
    sendDraftError(res, error);
  }
}

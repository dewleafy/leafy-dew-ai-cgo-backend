import { Request, Response } from "express";
import { z } from "zod";
import { logger } from "../../utils/logger";
import { getSalesRecovery } from "./recovery";
import { getActiveRecovery, runSalesRecoveryCycle } from "./recovery-engine";
import { getContentQueue, getAdRules, saveAdRules, validateAdRules, getMorningSnapshot, createAdLimitProposals, getWeeklyComparison, getAdLimits, getAdsSummary, getCancelRate, getMoneyActions, getMoneySummary, getReturnsByReason } from "./money.service";
import { MoneyBrandFilter } from "./money.types";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must use YYYY-MM-DD format");

function brandFrom(req: Request): MoneyBrandFilter {
  const raw = typeof req.query.brand === "string" ? req.query.brand.trim().toUpperCase() : "BOTH";
  return raw === "LEAFY_DEW" || raw === "ZIRO_KART" ? raw : "BOTH";
}

export async function getMoneySummaryController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  const rawBrand = typeof req.query.brand === "string" ? req.query.brand.trim().toUpperCase() : "BOTH";
  const brand: MoneyBrandFilter = rawBrand === "LEAFY_DEW" || rawBrand === "ZIRO_KART" ? rawBrand : "BOTH";
  try {
    const rawStart = typeof req.query.startDate === "string" ? req.query.startDate.trim() : "";
    const rawEnd = typeof req.query.endDate === "string" ? req.query.endDate.trim() : "";
    const result = await getMoneySummary({
      sellerId,
      brand,
      startDate: rawStart && rawEnd ? dateSchema.parse(rawStart) : undefined,
      endDate: rawStart && rawEnd ? dateSchema.parse(rawEnd) : undefined
    });
    res.json({ ok: true, sellerId, ...result });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ ok: false, message: "Dates must use YYYY-MM-DD format." });
      return;
    }
    logger.warn("Money summary failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not load the Money view. Check that settlement data has synced." });
  }
}

export async function getCancelRateController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  try {
    res.json({ ok: true, sellerId, ...(await getCancelRate(sellerId, 30)) });
  } catch (error) {
    logger.warn("Cancel rate failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not load the cancel rate." });
  }
}

export async function getReturnsByReasonController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  try {
    res.json({ ok: true, sellerId, ...(await getReturnsByReason(sellerId, 90, brandFrom(req))) });
  } catch (error) {
    logger.warn("Returns by reason failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not load returns." });
  }
}

export async function getMoneyActionsController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  try {
    res.json({ ok: true, sellerId, actions: await getMoneyActions(sellerId, brandFrom(req)) });
  } catch (error) {
    logger.warn("Money actions failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not build the to-do list." });
  }
}

export async function getAdsSummaryController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  try {
    res.json({ ok: true, sellerId, ...(await getAdsSummary(sellerId, 14, brandFrom(req))) });
  } catch (error) {
    logger.warn("Ads summary failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not load ads." });
  }
}

export async function getAdLimitsController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  try {
    res.json({ ok: true, sellerId, ...(await getAdLimits(sellerId, brandFrom(req))) });
  } catch (error) {
    logger.warn("Ad limits failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not check ad limits." });
  }
}

export async function createAdLimitProposalsController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  try {
    res.json({ ok: true, sellerId, ...(await createAdLimitProposals(sellerId)) });
  } catch (error) {
    logger.warn("Ad limit proposals failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not prepare the ad proposals." });
  }
}

export async function getWeeklyComparisonController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  try {
    res.json({ ok: true, sellerId, ...(await getWeeklyComparison(sellerId)) });
  } catch (error) {
    logger.warn("Weekly comparison failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not load the weekly comparison." });
  }
}

export async function getMorningSnapshotController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  try {
    res.json({ ok: true, sellerId, ...(await getMorningSnapshot(sellerId, brandFrom(req))) });
  } catch (error) {
    logger.warn("Morning snapshot failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not load the morning snapshot." });
  }
}

export async function getRulesController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  res.json({ ok: true, sellerId, rules: await getAdRules(sellerId) });
}

export async function saveRulesController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  const check = validateAdRules((req.body ?? {}) as Record<string, unknown>);
  if (!check.ok) {
    res.status(400).json({ ok: false, message: check.message });
    return;
  }
  try {
    res.json({ ok: true, sellerId, rules: await saveAdRules(sellerId, check.rules) });
  } catch (error) {
    logger.warn("Saving rules failed.", { message: error instanceof Error ? error.message : "Unknown error" });
    res.status(500).json({ ok: false, message: "Could not save your rules." });
  }
}

export async function getContentQueueController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  res.json({ ok: true, sellerId, ...(await getContentQueue(sellerId, brandFrom(req))) });
}

export async function getRecoveryController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  res.json({ ok: true, sellerId, ...(await getSalesRecovery(sellerId, brandFrom(req))) });
}

export async function getActiveRecoveryController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  res.json({ ok: true, sellerId, ...(await getActiveRecovery(sellerId)) });
}

export async function runRecoveryController(req: Request, res: Response): Promise<void> {
  const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
  res.json({ ok: true, sellerId, summary: await runSalesRecoveryCycle(sellerId, true) });
}

import express, { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { env } from "./config/env";
import { supabase } from "./db/supabase";
import { actionLedgerRoutes } from "./modules/action-ledger/action-ledger.routes";
import { activityLogRoutes } from "./modules/activity-logs/activity-logs.routes";
import { authRouter } from "./modules/auth/auth.routes";
import { requireAuth } from "./modules/auth/auth.middleware";
import { isAuthEnabled } from "./modules/auth/auth.service";
import { approvalExecutionRouter } from "./modules/approval-execution/approval-execution.routes";
import { aiGatewayRouter } from "./modules/ai-gateway/ai-gateway.routes";
import { alertCenterRouter } from "./modules/alert-center/alert-center.routes";
import { amazonAdsRouter } from "./modules/amazon-ads/amazon-ads.routes";
import { amazonSpRouter } from "./modules/amazon-sp/amazon-sp.routes";
import { amazonRouter } from "./modules/amazon/amazon.routes";
import { automationSettingsRoutes } from "./modules/automation-settings/automation-settings.routes";
import { brandReadinessRoutes } from "./modules/brand-readiness/brand-readiness.routes";
import { ceoReportRouter } from "./modules/ceo-report/ceo-report.routes";
import { competitorBenchmarkRouter } from "./modules/competitor-benchmark/competitor-benchmark.routes";
import { creativeRecommendationsRouter } from "./modules/creative-recommendations/creative-recommendations.routes";
import { dailyOrchestratorRouter } from "./modules/daily-orchestrator/daily-orchestrator.routes";
import { dataFreshnessRouter } from "./modules/data-freshness/data-freshness.routes";
import { engineRegistryRouter } from "./modules/engine-registry/engine-registry.routes";
import { engineRouterRouter } from "./modules/engine-router/engine-router.routes";
import { executionGatewayRouter } from "./modules/execution-gateway/execution-gateway.routes";
import { experimentRoutes } from "./modules/experiments/experiments.routes";
import { learningLoopRouter } from "./modules/learning-loop/learning-loop.routes";
import { learningSummaryRoutes } from "./modules/learning-summary/learning-summary.routes";
import { launchChecklistRouter } from "./modules/launch-checklist/launch-checklist.routes";
import { launchGateRouter } from "./modules/launch-gate/launch-gate.routes";
import { listingDraftsRouter } from "./modules/listing-drafts/listing-drafts.routes";
import { listingOptimizerRouter } from "./modules/listing-optimizer/listing-optimizer.routes";
import { listingExecutionRoutes } from "./modules/listing-execution/listing-execution.routes";
import { listingSchemaRouter } from "./modules/listing-schema/listing-schema.routes";
import { passportDraftExecutionRoutes } from "./modules/passport-draft-execution/passport-draft-execution.routes";
import { imageStudioRouter } from "./modules/image-studio/image-studio.routes";
import { backgroundSyncRouter } from "./modules/background-sync/background-sync.routes";
import { aplusContentRouter } from "./modules/aplus-content/aplus-content.routes";
import { startBackgroundAmazonSyncScheduler } from "./modules/background-sync/background-sync.service";
import { startAmazonFeeConfigScheduler } from "./modules/product-economics/amazon-fee-config.service";
import { listingReadinessRoutes } from "./modules/listing-readiness/listing-readiness.routes";
import { liveExecutionRouter } from "./modules/live-execution/live-execution.routes";
import { notificationOutboxRouter } from "./modules/notification-outbox/notification-outbox.routes";
import { strategyRouter } from "./modules/strategy/strategy.routes";
import { salesTrafficRouter } from "./modules/sales-traffic/sales-traffic.routes";
import { scorecardRouter } from "./modules/scorecard/scorecard.routes";
import { loopRouter } from "./modules/loop/loop.routes";
import { marketingRouter } from "./modules/marketing/marketing.routes";
import { blueprintEnginesRouter } from "./modules/blueprint-engines/blueprint-engines.routes";
import { playbooksRouter } from "./modules/playbooks/playbooks.routes";
import { brandHealthRouter } from "./modules/brand-health/brand-health.routes";
import { listingDetailsRouter } from "./modules/listing-details/listing-details.routes";
import { orderEconomicsRouter } from "./modules/order-economics/order-economics.routes";
import { moneyRouter } from "./modules/money/money.routes";
import { ppcExecutionRoutes } from "./modules/ppc-execution/ppc-execution.routes";
import { productEconomicsRouter } from "./modules/product-economics/product-economics.routes";
import { listAmazonSpListingsController } from "./modules/amazon-sp/amazon-sp.controller";
import { productMediaRouter } from "./modules/product-media/product-media.routes";
import { priceLiveRouter } from "./modules/listing-execution/price-live.routes";
import { productPassportRoutes } from "./modules/product-passports/product-passports.routes";
import { productionHealthRouter } from "./modules/production-health/production-health.routes";
import { maintenanceRouter } from "./modules/maintenance/maintenance.routes";
import { qaSmokeRouter } from "./modules/qa-smoke/qa-smoke.routes";
import { recommendationOutcomeRoutes } from "./modules/recommendation-outcomes/recommendation-outcomes.routes";
import { recommendationsRouter } from "./modules/recommendations/recommendations.routes";
import { rollbackRouter } from "./modules/rollback/rollback.routes";
import { safetyControlRouter } from "./modules/safety-control/safety-control.routes";
import { schedulerControlRouter } from "./modules/scheduler-control/scheduler-control.routes";
import { securityGuardrailsRouter } from "./modules/security-guardrails/security-guardrails.routes";
import { socialContentLogRouter } from "./modules/social-content-log/social-content-log.routes";
import { socialDraftsRouter } from "./modules/social-drafts/social-drafts.routes";
import { instagramPublishRouter } from "./modules/instagram-publish/instagram-publish.routes";
import { socialMediaRouter } from "./modules/social-media/social-media.routes";
import { publicShopRouter, shopFeatureRouter } from "./modules/public-shop/public-shop.routes";
import { socialWriterRouter } from "./modules/social-writer/social-writer.routes";
import { socialAutopostRouter } from "./modules/social-autopost/social-autopost.routes";
import { creativeStudioRouter } from "./modules/creative-studio/creative-studio.routes";
import { socialCommentsRouter } from "./modules/social-comments/social-comments.routes";
import { socialSummaryRouter } from "./modules/social-summary/social-summary.routes";
import { startSocialAutopostScheduler } from "./modules/social-autopost/social-autopost.service";
import { todayCommandRouter } from "./modules/today-command/today-command.routes";
import { asyncHandler } from "./utils/async-handler";
import { logger } from "./utils/logger";

const app = express();
const port = env.PORT;
const allowedCorsOrigins = new Set<string>([
  "http://localhost:5173",
  "http://localhost:5174",
  "https://leafydew.in",
  "https://www.leafydew.in",
  "https://app.leafydew.in",
  "https://leafy-dew-ai-cgo-frontend.vercel.app",
  "https://leafy-dew-ai-cgo-frontend-hbtvzjmy8-dewleafy-9519s-projects.vercel.app",
]);
const corsAllowMethods = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const corsAllowHeaders = "Content-Type,Authorization,x-cron-secret";

app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;

  if (origin && allowedCorsOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }

  res.setHeader("Access-Control-Allow-Methods", corsAllowMethods);
  res.setHeader("Access-Control-Allow-Headers", corsAllowHeaders);
  res.setHeader("Access-Control-Max-Age", "86400");

  if (req.method === "OPTIONS") {
    res.status(204).send();
    return;
  }

  next();
});

// Owner picture uploads arrive as base64 (up to 5 MB picture), so only these paths get a bigger body limit.
app.use("/api/product-media/owner-picture", express.json({ limit: "8mb" }));
app.use(express.json());

// Founder login. /api/auth/* stays open; everything else under /api needs a token once
// APP_PASSWORD is set (see modules/auth). /health stays open for Railway.
app.use("/api/auth", authRouter);
app.use("/api/public/shop", publicShopRouter);
app.use("/api", requireAuth);

function getSupabaseKeyPrefix(key: string | undefined): "sb_secret" | "sb_publishable" | "jwt" | "other" | "missing" {
  if (!key) {
    return "missing";
  }

  if (key.startsWith("sb_secret")) {
    return "sb_secret";
  }

  if (key.startsWith("sb_publishable")) {
    return "sb_publishable";
  }

  if (key.split(".").length === 3) {
    return "jwt";
  }

  return "other";
}

function sanitizeDatabaseErrorMessage(message: string): string {
  return sanitizeErrorMessage(message);
}

function sanitizeErrorMessage(message: string): string {
  const secretValues = [
    env.SUPABASE_SERVICE_ROLE_KEY,
    env.AMAZON_LWA_CLIENT_SECRET,
    env.AMAZON_ADS_CLIENT_SECRET,
    env.ENCRYPTION_KEY,
    env.CRON_SECRET
  ].filter((value): value is string => Boolean(value));

  return secretValues.reduce(
    (safeMessage, secretValue) => safeMessage.replaceAll(secretValue, "[REDACTED]"),
    message
  );
}

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: "Leafy Dew AI-CGO backend",
    timestamp: new Date().toISOString()
  });
});

app.get("/api/system/config-check", (_req: Request, res: Response) => {
  const supabaseUrl = env.SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;

  res.json({
    supabaseUrlPresent: Boolean(supabaseUrl),
    supabaseUrlLooksValid: Boolean(supabaseUrl && URL.canParse(supabaseUrl)),
    supabaseKeyPresent: Boolean(supabaseKey),
    supabaseKeyPrefix: getSupabaseKeyPrefix(supabaseKey),
    nodeEnv: env.NODE_ENV,
    port: String(port)
  });
});

app.get("/api/system/db-health", async (_req: Request, res: Response) => {
  try {
    const { count, error } = await supabase.from("amazon_connections").select("id", {
      count: "exact",
      head: true
    });

    if (error) {
      logger.warn("Supabase health check failed.", {
        message: sanitizeErrorMessage(error.message)
      });

      res.status(503).json({
        ok: false,
        error: "Database connection failed",
        message: sanitizeDatabaseErrorMessage(error.message)
      });
      return;
    }

    res.json({
      ok: true,
      database: "connected",
      amazonConnectionsCount: count ?? 0,
      message: "Backend can reach Supabase."
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown database error";

    logger.warn("Supabase health check could not reach the database.", {
      message: sanitizeErrorMessage(message)
    });

    res.status(503).json({
      ok: false,
      error: "Database connection failed",
      message: sanitizeDatabaseErrorMessage(message)
    });
  }
});

app.use("/api/amazon", amazonRouter);
app.use("/api/amazon-ads", amazonAdsRouter);
app.use("/api/amazon-sp", amazonSpRouter);
app.use("/api/action-ledger", actionLedgerRoutes);
app.use("/api/activity-logs", activityLogRoutes);
app.use("/api/approval-execution", approvalExecutionRouter);
app.use("/api/ai-gateway", aiGatewayRouter);
app.use("/api/alert-center", alertCenterRouter);
app.use("/api/automation-settings", automationSettingsRoutes);
app.use("/api/brand-readiness", brandReadinessRoutes);
app.use("/api/ceo-report", ceoReportRouter);
app.use("/api/competitor-benchmark", competitorBenchmarkRouter);
app.use("/api/creative-recommendations", creativeRecommendationsRouter);
app.use("/api/daily-orchestrator", dailyOrchestratorRouter);
app.use("/api/data-freshness", dataFreshnessRouter);
app.use("/api/engine-registry", engineRegistryRouter);
app.use("/api/engine-router", engineRouterRouter);
app.use("/api/execution-gateway", executionGatewayRouter);
app.use("/api/experiments", experimentRoutes);
app.use("/api/learning-loop", learningLoopRouter);
app.use("/api/learning-summary", learningSummaryRoutes);
app.use("/api/launch-checklist", launchChecklistRouter);
app.use("/api/launch-gate", launchGateRouter);
app.use("/api/listing-drafts", listingDraftsRouter);
app.use("/api/listing-optimizer", listingOptimizerRouter);
app.use("/api/listing-schema", listingSchemaRouter);
app.use("/api/background-sync", backgroundSyncRouter);
app.use("/api/image-studio", imageStudioRouter);
app.use("/api/aplus-content", aplusContentRouter);
app.use("/api/listing-execution", listingExecutionRoutes);
app.use("/api/passport-draft-execution", passportDraftExecutionRoutes);
app.use("/api/listing-readiness", listingReadinessRoutes);
app.use("/api/live-execution", liveExecutionRouter);
app.use("/api/notification-outbox", notificationOutboxRouter);
app.use("/api/order-economics", orderEconomicsRouter);
app.use("/api/money", moneyRouter);
app.use("/api/sales-traffic", salesTrafficRouter);
app.use("/api/scorecard", scorecardRouter);
app.use("/api/loop", loopRouter);
app.use("/api/marketing", marketingRouter);
app.use("/api/blueprint-engines", blueprintEnginesRouter);
app.use("/api/playbooks", playbooksRouter);
app.use("/api/brand-health", brandHealthRouter);
app.use("/api/listing-details", listingDetailsRouter);
app.use("/api/strategy", strategyRouter);
app.use("/api/ppc-execution", ppcExecutionRoutes);
app.use("/api/product-economics", productEconomicsRouter);
app.use("/api/product-media", productMediaRouter);
app.use("/api/price-live", priceLiveRouter);
app.use("/api/product-passport", productPassportRoutes);
app.use("/api/product-passports", productPassportRoutes);
app.use("/api/products", productPassportRoutes);
app.get("/api/listings", asyncHandler(listAmazonSpListingsController));
app.use("/api/production-health", productionHealthRouter);
app.use("/api/social-content-log", socialContentLogRouter);
app.use("/api/social-drafts", socialDraftsRouter);
app.use("/api/instagram", instagramPublishRouter);
app.use("/api/social-media", socialMediaRouter);
app.use("/api/shop-feature", shopFeatureRouter);
app.use("/api/social-writer", socialWriterRouter);
app.use("/api/social-autopost", socialAutopostRouter);
app.use("/api/creative-studio", creativeStudioRouter);
app.use("/api/social-comments", socialCommentsRouter);
app.use("/api/social-summary", socialSummaryRouter);
app.use("/api/maintenance", maintenanceRouter);
app.use("/api/qa-smoke", qaSmokeRouter);
app.use("/api/recommendation-outcomes", recommendationOutcomeRoutes);
app.use("/api/recommendations", recommendationsRouter);
app.use("/api/rollback", rollbackRouter);
app.use("/api/safety-control", safetyControlRouter);
app.use("/api/scheduler-control", schedulerControlRouter);
app.use("/api/security-guardrails", securityGuardrailsRouter);
app.use("/api/today-command", todayCommandRouter);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ message: "Route not found." });
});

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof ZodError) {
    res.status(400).json({
      message: "Validation error.",
      issues: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message
      }))
    });
    return;
  }

  const message = sanitizeErrorMessage(
    error instanceof Error ? error.message : "Unexpected server error."
  );
  logger.error("Request failed.", { message });

  res.status(500).json({
    message
  });
});

app.listen(port, () => {
  logger.info(`Leafy Dew AI-CGO backend running on port ${port}`);
  if (isAuthEnabled()) {
    logger.info("API login is ON.");
  } else {
    logger.warn("API login is OFF: set APP_PASSWORD to require sign-in. Anyone with the URL can call the API.");
  }
  startBackgroundAmazonSyncScheduler();
  startAmazonFeeConfigScheduler();
  startSocialAutopostScheduler();
});

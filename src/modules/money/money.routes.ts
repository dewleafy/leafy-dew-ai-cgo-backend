import { Router } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { getActiveRecoveryController, runRecoveryController, getRecoveryController, getContentQueueController, getRulesController, saveRulesController, getMorningSnapshotController, createAdLimitProposalsController, getWeeklyComparisonController, getAdLimitsController, getAdsSummaryController, getCancelRateController, getMoneyActionsController, getReturnsByReasonController, getMoneySummaryController } from "./money.controller";

export const moneyRouter = Router();

moneyRouter.get("/summary", asyncHandler(getMoneySummaryController));
moneyRouter.get("/cancel-rate", asyncHandler(getCancelRateController));
moneyRouter.get("/returns", asyncHandler(getReturnsByReasonController));
moneyRouter.get("/actions", asyncHandler(getMoneyActionsController));
moneyRouter.get("/ads", asyncHandler(getAdsSummaryController));
moneyRouter.get("/ad-limits", asyncHandler(getAdLimitsController));
moneyRouter.post("/ad-limit-proposals", asyncHandler(createAdLimitProposalsController));
moneyRouter.get("/weekly", asyncHandler(getWeeklyComparisonController));
moneyRouter.get("/morning", asyncHandler(getMorningSnapshotController));
moneyRouter.get("/rules", asyncHandler(getRulesController));
moneyRouter.put("/rules", asyncHandler(saveRulesController));
moneyRouter.get("/content-queue", asyncHandler(getContentQueueController));
moneyRouter.get("/recovery", asyncHandler(getRecoveryController));
moneyRouter.get("/recovery/active", asyncHandler(getActiveRecoveryController));
moneyRouter.post("/recovery/run", asyncHandler(runRecoveryController));

import { Router } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { getAdsSummaryController, getCancelRateController, getMoneyActionsController, getReturnsByReasonController, getMoneySummaryController } from "./money.controller";

export const moneyRouter = Router();

moneyRouter.get("/summary", asyncHandler(getMoneySummaryController));
moneyRouter.get("/cancel-rate", asyncHandler(getCancelRateController));
moneyRouter.get("/returns", asyncHandler(getReturnsByReasonController));
moneyRouter.get("/actions", asyncHandler(getMoneyActionsController));
moneyRouter.get("/ads", asyncHandler(getAdsSummaryController));

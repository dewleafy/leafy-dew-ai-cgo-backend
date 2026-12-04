import { Router } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { getCancelRateController, getReturnsByReasonController, getMoneySummaryController } from "./money.controller";

export const moneyRouter = Router();

moneyRouter.get("/summary", asyncHandler(getMoneySummaryController));
moneyRouter.get("/cancel-rate", asyncHandler(getCancelRateController));
moneyRouter.get("/returns", asyncHandler(getReturnsByReasonController));

import { Router } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { getMoneySummaryController } from "./money.controller";

export const moneyRouter = Router();

moneyRouter.get("/summary", asyncHandler(getMoneySummaryController));

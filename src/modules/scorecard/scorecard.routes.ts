import { Router } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { getDecisions } from "./decide.service";
import { getScorecard } from "./scorecard.service";

export const scorecardRouter = Router();

scorecardRouter.get(
  "/summary",
  asyncHandler(async (req, res) => {
    const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
    const days = typeof req.query.days === "string" ? Number(req.query.days) : 30;
    res.json({ ok: true, data: await getScorecard(sellerId, days) });
  })
);

scorecardRouter.get(
  "/decide",
  asyncHandler(async (req, res) => {
    const sellerId = typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default";
    res.json({ ok: true, data: await getDecisions(sellerId) });
  })
);

import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { addIdea, decideIdea, getMarketing, MarketingError } from "./marketing.service";
import { getAmazonReports, requestAmazonReports } from "../brand-analytics/brand-analytics.service";
import { getSearchWords } from "../brand-analytics/search-words.service";
import { RecordError } from "./records";
import { getInsights, getRecords, removeRecord, saveRecord } from "./records.service";

export const marketingRouter = Router();

const seller = (req: Request) => (typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default");

const handle = (work: (req: Request) => Promise<unknown>) =>
  asyncHandler(async (req: Request, res: Response) => {
    try {
      res.json({ ok: true, data: await work(req) });
    } catch (error) {
      if (error instanceof RecordError) { res.status(400).json({ ok: false, message: error.message }); return; }
      if (error instanceof MarketingError) { res.status(error.status).json({ ok: false, message: error.message }); return; }
      throw error;
    }
  });

marketingRouter.get("/", handle((req) => getMarketing(seller(req))));
marketingRouter.post("/ideas", handle((req) => addIdea(seller(req), (req.body ?? {}) as Record<string, unknown>)));
marketingRouter.post("/ideas/:id/decision", handle((req) => decideIdea(seller(req), String(req.params.id), (req.body ?? {}) as Record<string, unknown>)));
marketingRouter.get("/records", handle((req) => getRecords(seller(req))));
marketingRouter.get("/insights", handle((req) => getInsights(seller(req))));
marketingRouter.post("/records", handle((req) => saveRecord(seller(req), (req.body ?? {}) as Record<string, unknown>)));
marketingRouter.put("/records/:id", handle((req) => saveRecord(seller(req), (req.body ?? {}) as Record<string, unknown>, String(req.params.id))));
marketingRouter.post("/records/:id/remove", handle((req) => removeRecord(seller(req), String(req.params.id))));
marketingRouter.get("/amazon-data", handle((req) => getAmazonReports(seller(req))));
marketingRouter.post("/amazon-data", handle((req) => requestAmazonReports(seller(req))));
marketingRouter.get("/search-words", handle((req) => getSearchWords(seller(req), String(req.query.sku ?? ""))));

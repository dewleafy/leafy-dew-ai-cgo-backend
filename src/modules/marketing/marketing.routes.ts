import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { addIdea, decideIdea, getMarketing, MarketingError } from "./marketing.service";

export const marketingRouter = Router();

const seller = (req: Request) => (typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default");

const handle = (work: (req: Request) => Promise<unknown>) =>
  asyncHandler(async (req: Request, res: Response) => {
    try {
      res.json({ ok: true, data: await work(req) });
    } catch (error) {
      if (error instanceof MarketingError) { res.status(error.status).json({ ok: false, message: error.message }); return; }
      throw error;
    }
  });

marketingRouter.get("/", handle((req) => getMarketing(seller(req))));
marketingRouter.post("/ideas", handle((req) => addIdea(seller(req), (req.body ?? {}) as Record<string, unknown>)));
marketingRouter.post("/ideas/:id/decision", handle((req) => decideIdea(seller(req), String(req.params.id), (req.body ?? {}) as Record<string, unknown>)));

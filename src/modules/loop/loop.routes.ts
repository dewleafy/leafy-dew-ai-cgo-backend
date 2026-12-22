import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { checkTests, closeTest, LoopError, recordTrial, reviewTrialEntry, startTest } from "./loop.service";

export const loopRouter = Router();

const seller = (req: Request) => (typeof req.query.sellerId === "string" && req.query.sellerId.trim() ? req.query.sellerId.trim() : "default");
const text = (v: unknown) => (typeof v === "string" ? v : "");

const handle = (work: (req: Request) => Promise<unknown>) =>
  asyncHandler(async (req: Request, res: Response) => {
    try {
      res.json({ ok: true, data: await work(req) });
    } catch (error) {
      if (error instanceof LoopError) { res.status(error.status).json({ ok: false, message: error.message }); return; }
      throw error;
    }
  });

loopRouter.get("/", handle(async (req) => ({ tests: await checkTests(seller(req)), trial: await recordTrial(seller(req)) })));
loopRouter.post("/tests", handle((req) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  return startTest(seller(req), { asin: text(body.asin), kind: text(body.kind), changed: text(body.changed), previous: text(body.previous) });
}));
loopRouter.post("/tests/:id/close", handle((req) => closeTest(seller(req), String(req.params.id))));
loopRouter.post("/trial/:id/review", handle((req) => reviewTrialEntry(seller(req), String(req.params.id), (req.body as { agree?: unknown })?.agree === true)));

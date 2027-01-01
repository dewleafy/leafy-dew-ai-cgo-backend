import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { getAdCare, setAdCare, undoAdCare } from "../ad-care/ad-care.service";
import { getAutoStatus, setAuto, undoAutoBid } from "./autobid.service";
import { actOnItem, getWeek } from "../weekly/week.service";
import { getAutopilot, setAutopilot, undoAutopilotTitle } from "../weekly/autopilot.service";
import { getPrepare, setPrepare } from "../weekly/prepare.service";
import { checkPickups } from "../pickup-check/pickup.service";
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
loopRouter.get("/auto", handle((req) => getAutoStatus(seller(req), req.query.preview === "1")));
loopRouter.post("/auto", handle((req) => {
  const body = (req.body ?? {}) as { reviewed?: unknown; switchedOn?: unknown };
  return setAuto(seller(req), { reviewed: body.reviewed === true, switchedOn: typeof body.switchedOn === "boolean" ? body.switchedOn : undefined });
}));
loopRouter.post("/auto/:id/undo", handle((req) => undoAutoBid(seller(req), String(req.params.id))));
loopRouter.get("/adcare", handle((req) => getAdCare(seller(req), req.query.preview === "1")));
loopRouter.post("/adcare", handle(async (req) => {
  const on = (req.body as { switchedOn?: unknown })?.switchedOn;
  if (typeof on !== "boolean") throw new LoopError(400, "Say on or off.");
  await setAdCare(seller(req), on);
  return getAdCare(seller(req), false);
}));
loopRouter.post("/adcare/:id/undo", handle((req) => undoAdCare(seller(req), String(req.params.id))));
loopRouter.get("/autopilot", handle((req) => getAutopilot(seller(req))));
loopRouter.post("/autopilot", handle(async (req) => {
  const on = (req.body as { switchedOn?: unknown })?.switchedOn;
  if (typeof on !== "boolean") throw new LoopError(400, "Say on or off.");
  await setAutopilot(seller(req), on);
  return getAutopilot(seller(req));
}));
loopRouter.post("/autopilot/undo", handle(async (req) => {
  const key = (req.body as { key?: unknown })?.key;
  if (typeof key !== "string" || !key) throw new LoopError(400, "Say which change.");
  await undoAutopilotTitle(seller(req), key);
  return getAutopilot(seller(req));
}));
loopRouter.get("/prepare", handle((req) => getPrepare(seller(req))));
loopRouter.post("/prepare", handle(async (req) => {
  const on = (req.body as { switchedOn?: unknown })?.switchedOn;
  if (typeof on !== "boolean") throw new LoopError(400, "Say on or off.");
  await setPrepare(seller(req), on);
  return getPrepare(seller(req));
}));
loopRouter.get("/pickups", handle((req) => checkPickups(seller(req))));
loopRouter.get("/week", handle((req) => getWeek(seller(req))));
loopRouter.post("/week/act", handle((req) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  return actOnItem(seller(req), text(body.key), body.action === "skip" ? "skip" : "approve", text(body.previous));
}));

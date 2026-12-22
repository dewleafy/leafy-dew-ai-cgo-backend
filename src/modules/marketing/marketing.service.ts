import { supabase } from "../../db/supabase";
import { getBrandHealth } from "../brand-health/brand-health.service";
import { resolveBrandName } from "../brand-readiness/brand-readiness.service";
import { getScorecard } from "../scorecard/scorecard.service";
import { adAction, channelReturn, ideaScore, SCORE_WEIGHTS, unitEconomics, type Economics, type Scores } from "./marketing-math";

// Ideas are kept in the experiments table under this key, with each monthly decision as an event.
const IDEA = "P5_IDEA";
const DECISIONS = ["SCALE", "CHANGE", "STOP"] as const;
export type Decision = (typeof DECISIONS)[number];

export class MarketingError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const indiaDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const r2 = (v: number) => Math.round(v * 100) / 100;

const STAGES = ["IDEA", "TEST", "LAUNCH"] as const;
// Our own allowance on top of the budget when asking for money.
const CONTINGENCY = 0.2;

type IdeaData = { stage?: (typeof STAGES)[number]; detail: string; owner: string; budget: number; scores: Scores; economics: Economics | null; decision: Decision | null; decidedOn: string | null };
type IdeaRow = { id: string; name: string | null; status: string; end_date: string | null; created_at: string; before_metrics: IdeaData };

function toIdea(row: IdeaRow) {
  const data = row.before_metrics;
  const stopped = data.decision === "STOP";
  return {
    id: row.id, title: row.name ?? "Idea", ...data, dueDate: row.end_date, createdOn: indiaDay(new Date(row.created_at)),
    stage: data.stage ?? "IDEA", ask: Math.round(data.budget * (1 + CONTINGENCY)),
    score: ideaScore(data.scores), unit: data.economics ? unitEconomics(data.economics) : null,
    open: !stopped, due: !stopped && Boolean(row.end_date && row.end_date <= indiaDay())
  };
}

async function readIdeas(sellerId: string) {
  const { data, error } = await supabase.from("experiments").select("id, name, status, end_date, created_at, before_metrics").eq("seller_id", sellerId).eq("engine_key", IDEA).order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error("Could not load your ideas.");
  return ((data ?? []) as IdeaRow[]).map(toIdea).sort((a, b) => Number(b.open) - Number(a.open) || b.score - a.score);
}

async function readBudget(sellerId: string) {
  const card = await getScorecard(sellerId, 30);
  const advertised = card.products.filter((p) => p.adSpend > 0).map((p) => ({ ...p, brand: resolveBrandName({ sku: p.sku, product_name: p.productName }) }));
  const brands = [...new Set(card.products.map((p) => resolveBrandName({ sku: p.sku, product_name: p.productName })))].map((brand) => {
    const all = card.products.filter((p) => resolveBrandName({ sku: p.sku, product_name: p.productName }) === brand);
    const own = advertised.filter((p) => p.brand === brand);
    const adSpend = r2(own.reduce((a, p) => a + p.adSpend, 0));
    const sales = r2(all.reduce((a, p) => a + p.allSales, 0));
    return { brand, sales, adSpend, adSales: r2(own.reduce((a, p) => a + p.adSales, 0)), tacos: sales > 0 ? r2(adSpend / sales) : null, ...{ adReturn: channelReturn(own) } };
  });
  const products = advertised.map((p) => ({ asin: p.asin, name: p.productName ?? p.sku ?? p.asin, adSpend: p.adSpend, adSales: p.adSales, action: adAction(p) })).sort((a, b) => b.adSpend - a.adSpend);
  return { days: card.days, brands, products };
}

export async function getMarketing(sellerId: string) {
  const [health, budget, ideas] = await Promise.all([getBrandHealth(sellerId, 30), readBudget(sellerId), readIdeas(sellerId)]);
  return { health: health.brands, budget, ideas, weights: SCORE_WEIGHTS };
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const amount = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
const score = (v: unknown) => Math.min(Math.max(Math.round(Number(v)) || 1, 1), 5);
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

export async function addIdea(sellerId: string, body: Record<string, unknown>): Promise<void> {
  const title = clean(body.title, 120);
  const owner = clean(body.owner, 60);
  const dueDate = clean(body.dueDate, 10);
  if (!title || !owner || !isDay(dueDate)) throw new MarketingError(400, "An idea needs a name, an owner and a date.");
  const scores = (body.scores ?? {}) as Record<string, unknown>;
  const eco = (body.economics ?? null) as Record<string, unknown> | null;
  const data: IdeaData = {
    detail: clean(body.detail, 1000), owner, budget: amount(body.budget),
    scores: { demand: score(scores.demand), profit: score(scores.profit), brandFit: score(scores.brandFit), ease: score(scores.ease) },
    economics: eco && amount(eco.price) > 0
      ? { price: amount(eco.price), landedCost: amount(eco.landedCost), fees: amount(eco.fees), returnsCost: amount(eco.returnsCost), investment: amount(eco.investment), monthlyUnits: amount(eco.monthlyUnits) }
      : null,
    decision: null, decidedOn: null
  };
  const { error } = await supabase.from("experiments").insert({ seller_id: sellerId, engine_key: IDEA, experiment_type: "OTHER", name: title, experiment_name: title, status: "PLANNED", end_date: dueDate, before_metrics: data });
  if (error) throw new Error("Could not save the idea.");
}

// The monthly showcase: every idea gets Scale, Change or Stop, with an owner, a budget and a next date.
export async function decideIdea(sellerId: string, id: string, body: Record<string, unknown>): Promise<void> {
  const decision = clean(body.decision, 10).toUpperCase() as Decision;
  const owner = clean(body.owner, 60);
  const dueDate = clean(body.dueDate, 10);
  if (!DECISIONS.includes(decision)) throw new MarketingError(400, "Choose Scale, Change or Stop.");
  if (!owner || !isDay(dueDate)) throw new MarketingError(400, "A decision needs an owner and a date.");
  if (decision !== "STOP" && dueDate <= indiaDay()) throw new MarketingError(400, "Choose a next review date after today.");
  const { data: row, error } = await supabase.from("experiments").select("before_metrics").eq("seller_id", sellerId).eq("engine_key", IDEA).eq("id", id).maybeSingle();
  if (error) throw new Error("Could not load the idea.");
  if (!row) throw new MarketingError(404, "Idea not found.");
  const before = row.before_metrics as IdeaData;
  // Scale moves the idea to its next gate.
  const stage = decision === "SCALE" ? STAGES[Math.min(STAGES.indexOf(before.stage ?? "IDEA") + 1, STAGES.length - 1)] : before.stage ?? "IDEA";
  const data: IdeaData = { ...before, stage, owner, budget: amount(body.budget), decision, decidedOn: indiaDay() };
  const update = await supabase.from("experiments").update({ before_metrics: data, end_date: dueDate, status: decision === "STOP" ? "CANCELLED" : "PLANNED", updated_at: new Date().toISOString() }).eq("id", id);
  if (update.error) throw new Error("Could not save the decision.");
  const event = await supabase.from("experiment_events").insert({ seller_id: sellerId, experiment_id: id, event_type: "DECIDED", actor: "founder", note: clean(body.note, 500) || null, metadata: { decision, owner, budget: data.budget, dueDate }, metrics_snapshot: {} });
  if (event.error) throw new Error("Could not record the decision.");
}

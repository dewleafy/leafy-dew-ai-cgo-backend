import { supabase } from "../../db/supabase";
import { logger } from "../../utils/logger";
import { getAdRules, type AdRules } from "./money.service";
import { buildRecoveryPlans, loadRecoveryInputs, MIN_STOCK_TO_START, type RecoveryPlan } from "./recovery";
import { pauseSkuAds } from "../ad-care/ad-care.service";
import { autopilotOn } from "../weekly/autopilot-state";

// Sales recovery engine. Runs by itself once a day. It opens a plan for a product that is not selling,
// checks it on day 2, 4 and 7, moves to the next step when the first one is not working, and closes it.
// TRIAL mode: anything that would change Amazon is only written down ("would do"). Nothing is sent to Amazon.

export const RECOVERY_MODE: "TRIAL" | "LIVE" = "TRIAL";
const DAY = 24 * 60 * 60 * 1000;
const MAX_ACTIVE = 10;
const MAX_NEW_PER_DAY = 5;
// Early warnings and stopped sellers may go past the usual limit, so they are never left waiting.
const MAX_URGENT_EXTRA = 3;
// A closed plan is not opened again straight away.
const REOPEN_AFTER_DAYS = 14;
const RUN_GAP_MS = 20 * 60 * 60 * 1000;

export type Baseline = { adImprPerDay: number; adClicksPerDay: number; adCostPerDay: number };
export type SinceStart = { days: number; orders: number; adImpr: number; adClicks: number; adCost: number };
export type CheckDecision = { decision: "SUCCESS" | "KEEP" | "NEXT_STEP" | "STOP_SPEND" | "FAIL"; message: string };

export function checkpointFor(day: number): 0 | 2 | 4 | 7 {
  return day >= 7 ? 7 : day >= 4 ? 4 : day >= 2 ? 2 : 0;
}

export function decideCheck(day: number, base: Baseline, since: SinceStart, stepIndex: number, stepCount: number, rules: AdRules): CheckDecision {
  if (since.orders >= 1) return { decision: "SUCCESS", message: `Day ${day}: ${since.orders} order${since.orders === 1 ? "" : "s"} arrived since the plan started. Keep it as it is.` };
  if (since.adCost > rules.adLimitOther) {
    return { decision: "STOP_SPEND", message: `Day ${day}: Rs ${Math.round(since.adCost)} spent on ads and no order. Your stop rule (Rs ${rules.adLimitOther}) says pause the ad.` };
  }
  if (day >= 7) return { decision: "FAIL", message: "Day 7: still no order. Pause the ad and decide whether to keep selling this product." };
  const d = Math.max(since.days, 1);
  const imprPerDay = since.adImpr / d;
  const clicksPerDay = since.adClicks / d;
  const improved = imprPerDay >= Math.max(base.adImprPerDay * 2, 30) || clicksPerDay >= Math.max(base.adClicksPerDay * 2, 2);
  if (improved) return { decision: "KEEP", message: `Day ${day}: views are going up (${Math.round(imprPerDay)} a day, was ${Math.round(base.adImprPerDay)}). Keep going.` };
  if (stepIndex + 1 < stepCount) return { decision: "NEXT_STEP", message: `Day ${day}: views and clicks have not moved. Moving to the next step.` };
  return { decision: "KEEP", message: `Day ${day}: no movement and no steps left. The decision comes on day 7.` };
}

type PlanRow = {
  id: string; sku: string; name: string | null; status: string; mode: string; started_at: string; step_index: number; last_check_day: number;
  baseline: Baseline; plan: Pick<RecoveryPlan, "steps" | "checkpoints" | "headline"> & { factors?: RecoveryPlan["factors"] };
};

async function event(sellerId: string, planId: string | null, sku: string | null, day: number | null, kind: string, message: string, detail: Record<string, unknown> = {}): Promise<void> {
  const { error } = await supabase.from("sales_recovery_events").insert({ seller_id: sellerId, plan_id: planId, sku, day, kind, message, detail });
  if (error) logger.warn("Could not save a sales recovery event.", { message: error.message });
}

async function measureSince(sellerId: string, sku: string, startedAt: string): Promise<SinceStart> {
  const started = new Date(startedAt);
  const days = Math.floor((Date.now() - started.getTime()) / DAY);
  const startDate = new Date(started.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const { data: ads } = await supabase.from("amazon_ads_advertised_product_daily_metrics").select("impressions, clicks, cost").eq("seller_id", sellerId).eq("advertised_sku", sku).gte("report_date", startDate).limit(2000);
  let adImpr = 0, adClicks = 0, adCost = 0;
  for (const a of (ads ?? []) as Array<{ impressions: number | null; clicks: number | null; cost: number | string | null }>) {
    adImpr += Number(a.impressions ?? 0); adClicks += Number(a.clicks ?? 0); adCost += Number(a.cost ?? 0);
  }
  const { data: items } = await supabase.from("amazon_sp_order_items").select("amazon_order_id").eq("seller_id", sellerId).eq("sku", sku).limit(2000);
  const ids = [...new Set(((items ?? []) as Array<{ amazon_order_id: string }>).map((i) => i.amazon_order_id))];
  let orders = 0;
  for (let n = 0; n < ids.length; n += 150) {
    const { data } = await supabase.from("amazon_sp_orders").select("amazon_order_id, order_status").eq("seller_id", sellerId).gte("purchase_date", started.toISOString()).in("amazon_order_id", ids.slice(n, n + 150));
    orders += ((data ?? []) as Array<{ order_status: string | null }>).filter((o) => !/cancel+ed/i.test(o.order_status ?? "")).length;
  }
  return { days, orders, adImpr, adClicks, adCost };
}

function wouldDo(step: { action: string } | undefined, live = false): string {
  if (live) return step ? `Next step: ${step.action}` : "No further step.";
  return step ? `Trial mode: would do "${step.action}" (nothing was sent to Amazon).` : "Trial mode: no further step.";
}

export async function runSalesRecoveryCycle(sellerId: string, force = false): Promise<string> {
  if (!force) {
    const since = new Date(Date.now() - RUN_GAP_MS).toISOString();
    const { data } = await supabase.from("sales_recovery_events").select("id").eq("seller_id", sellerId).eq("kind", "DAILY_RUN").gte("created_at", since).limit(1);
    if ((data ?? []).length > 0) return "Sales recovery: already ran in the last 20 hours, skipped.";
  }
  const rules = await getAdRules(sellerId);
  // With automatic mode on, the one Amazon change recovery makes (pausing an ad that sells nothing) is done.
  const live = await autopilotOn(sellerId);
  const mode = live ? "LIVE" : RECOVERY_MODE;
  const pauseOrRecord = async (p: PlanRow, cp: number, would: string) => {
    if (!live) { await event(sellerId, p.id, p.sku, cp, "WOULD_DO", would); return; }
    const paused = await pauseSkuAds(sellerId, p.sku, "Recovery plan: no order after spending past the limit.").catch(() => 0);
    await event(sellerId, p.id, p.sku, cp, "DONE", paused ? `Paused ${paused} ad(s) on this product. Undo it under Automatic ad care.` : "No running ad to pause on this product.");
  };
  let checked = 0, opened = 0, closed = 0;

  // 1. check active plans
  const { data: active } = await supabase.from("sales_recovery_plans").select("*").eq("seller_id", sellerId).eq("status", "ACTIVE");
  const plans = (active ?? []) as PlanRow[];
  for (const p of plans) {
    const day = Math.floor((Date.now() - new Date(p.started_at).getTime()) / DAY);
    const cp = checkpointFor(day);
    if (cp === 0 || cp <= p.last_check_day) continue;
    const since = await measureSince(sellerId, p.sku, p.started_at);
    const steps = p.plan.steps ?? [];
    const dec = decideCheck(cp, p.baseline, since, p.step_index, steps.length, rules);
    checked += 1;
    await event(sellerId, p.id, p.sku, cp, "CHECK", dec.message, { since, decision: dec.decision });
    let update: Record<string, unknown> = { last_check_day: cp };
    if (dec.decision === "NEXT_STEP") {
      const next = p.step_index + 1;
      update = { ...update, step_index: next };
      await event(sellerId, p.id, p.sku, cp, "STEP_CHANGE", `Now on step ${next + 1}: ${steps[next]?.action ?? ""}`);
      await event(sellerId, p.id, p.sku, cp, "WOULD_DO", wouldDo(steps[next], live));
    } else if (dec.decision === "STOP_SPEND") {
      await pauseOrRecord(p, cp, "Trial mode: would pause the ad on this product (nothing was sent to Amazon).");
      update = { ...update, step_index: Math.min(p.step_index + 1, Math.max(steps.length - 1, 0)) };
    } else if (dec.decision === "SUCCESS" || dec.decision === "FAIL") {
      update = { ...update, status: dec.decision === "SUCCESS" ? "SUCCEEDED" : "FAILED", closed_at: new Date().toISOString(), close_reason: dec.message };
      closed += 1;
      if (dec.decision === "FAIL") await pauseOrRecord(p, cp, "Trial mode: would pause the ad on this product and ask you whether to keep selling it.");
    }
    await supabase.from("sales_recovery_plans").update(update).eq("id", p.id);
  }

  // 2. open new plans (limited per day and in total)
  const stillActive = plans.length - closed;
  const room = Math.max(0, Math.min(MAX_NEW_PER_DAY, MAX_ACTIVE - stillActive));
  const urgentRoom = Math.max(0, Math.min(MAX_NEW_PER_DAY, MAX_ACTIVE + MAX_URGENT_EXTRA - stillActive));
  if (urgentRoom > 0) {
    const inputs = await loadRecoveryInputs(sellerId);
    const bySku = new Map(inputs.map((i) => [i.sku, i]));
    const candidates = buildRecoveryPlans(inputs, rules);
    const activeSkus = new Set(plans.filter((p) => !["SUCCEEDED", "FAILED"].includes(p.status)).map((p) => p.sku));
    const { data: recent } = await supabase.from("sales_recovery_plans").select("sku").eq("seller_id", sellerId).neq("status", "ACTIVE").gte("closed_at", new Date(Date.now() - REOPEN_AFTER_DAYS * DAY).toISOString());
    for (const r of (recent ?? []) as Array<{ sku: string }>) activeSkus.add(r.sku);
    for (const c of candidates) {
      if (opened >= urgentRoom) break;
      const i = bySku.get(c.sku);
      if (opened >= room && c.case !== "FADING" && c.case !== "STOPPED_SELLING") continue;
      if (!i || activeSkus.has(c.sku) || (i.quantity ?? 0) < MIN_STOCK_TO_START) continue;
      const { data: ins, error } = await supabase.from("sales_recovery_plans").insert({
        seller_id: sellerId, sku: c.sku, name: c.name, case_type: c.case, mode,
        baseline: { adImprPerDay: i.adImpr7 / 7, adClicksPerDay: i.adClicks7 / 7, adCostPerDay: i.adCost7 / 7 },
        plan: { steps: c.steps, checkpoints: c.checkpoints, headline: c.headline, factors: c.factors }
      }).select("id").single();
      if (error || !ins) continue; // unique index: already has an active plan
      opened += 1;
      await event(sellerId, ins.id, c.sku, 0, "STARTED", `${c.headline}. Plan opened with ${c.steps.length} step${c.steps.length === 1 ? "" : "s"}.`);
      await event(sellerId, ins.id, c.sku, 0, "WOULD_DO", wouldDo(c.steps[0], live));
    }
  }

  const summary = `Sales recovery (${mode}): ${plans.length} active plan(s) looked at, ${checked} checked, ${closed} closed, ${opened} opened.`;
  await event(sellerId, null, null, null, "DAILY_RUN", summary);
  return summary;
}

export async function getActiveRecovery(sellerId: string): Promise<{ mode: string; trialStartedAt: string | null; plans: Array<PlanRow & { day: number; events: Array<{ day: number | null; kind: string; message: string; created_at: string }> }> }> {
  const { data: rows } = await supabase.from("sales_recovery_plans").select("*").eq("seller_id", sellerId).order("started_at", { ascending: false }).limit(30);
  const plans = (rows ?? []) as PlanRow[];
  const ids = plans.map((p) => p.id);
  const { data: evs } = ids.length ? await supabase.from("sales_recovery_events").select("plan_id, day, kind, message, created_at").in("plan_id", ids).order("created_at", { ascending: true }) : { data: [] };
  const byPlan = new Map<string, Array<{ day: number | null; kind: string; message: string; created_at: string }>>();
  for (const e of (evs ?? []) as Array<{ plan_id: string; day: number | null; kind: string; message: string; created_at: string }>) {
    const list = byPlan.get(e.plan_id) ?? [];
    list.push({ day: e.day, kind: e.kind, message: e.message, created_at: e.created_at });
    byPlan.set(e.plan_id, list);
  }
  const { data: first } = await supabase.from("sales_recovery_plans").select("created_at").eq("seller_id", sellerId).order("created_at", { ascending: true }).limit(1);
  return {
    mode: (await autopilotOn(sellerId)) ? "LIVE" : RECOVERY_MODE,
    trialStartedAt: (first ?? [])[0] ? (first as Array<{ created_at: string }>)[0].created_at : null,
    plans: plans.map((p) => ({ ...p, day: Math.floor((Date.now() - new Date(p.started_at).getTime()) / DAY), events: byPlan.get(p.id) ?? [] }))
  };
}

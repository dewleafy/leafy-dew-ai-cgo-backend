import { supabase } from "../../db/supabase";
import { getDecisions } from "../scorecard/decide.service";
import { earlyWarning, judge, TRIAL_DAYS, type WindowStats } from "./loop-math";
import { getTestHistory } from "./loop-history";

const TEST = "P4_LOOP";
const TRIAL = "P4_TRIAL";
// Visit reports arrive late; after this many days past the end date the test is judged on what there is.
const LATE_DATA_DAYS = 5;

const indiaDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const num = (v: unknown) => Number(v) || 0;

export class LoopError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

type TestRow = {
  id: string; sku: string | null; asin: string; name: string | null; status: string; result_status: string | null; result_summary: string | null;
  start_date: string; end_date: string; created_at: string;
  before_metrics: WindowStats & { kind: string; changed: string; previous: string; profitBeforeAds: number | null; breakEvenAcos: number | null };
  after_metrics: (WindowStats & { undone?: boolean }) | null;
  target_metrics: { passMark?: string };
};

// Visits and ad results for one product between two days (both included). Days with no visit report are left out.
async function windowStats(sellerId: string, asin: string, from: string, to: string): Promise<WindowStats> {
  const stats: WindowStats = { days: 0, visits: 0, units: 0, impressions: 0, clicks: 0, adSpend: 0, adSales: 0 };
  if (to < from) return stats;
  const [traffic, ads] = await Promise.all([
    supabase.from("amazon_sp_sales_traffic").select("snapshot_date, sessions, units_ordered").eq("seller_id", sellerId).eq("child_asin", asin).gte("snapshot_date", from).lte("snapshot_date", to).limit(1000),
    supabase.from("amazon_ads_advertised_product_daily_metrics").select("impressions, clicks, cost, sales").eq("seller_id", sellerId).eq("advertised_asin", asin).gte("report_date", from).lte("report_date", to).limit(1000)
  ]);
  if (traffic.error || ads.error) throw new Error("Could not load visits and ad results.");
  const days = new Set<string>();
  for (const r of traffic.data ?? []) {
    if (num(r.sessions) <= 0) continue;
    days.add(String(r.snapshot_date));
    stats.visits += num(r.sessions);
    stats.units += num(r.units_ordered);
  }
  stats.days = days.size;
  for (const r of ads.data ?? []) {
    stats.impressions += num(r.impressions);
    stats.clicks += num(r.clicks);
    stats.adSpend += num(r.cost);
    stats.adSales += num(r.sales);
  }
  return stats;
}

async function readTests(sellerId: string): Promise<TestRow[]> {
  const { data, error } = await supabase.from("experiments").select("*").eq("seller_id", sellerId).eq("engine_key", TEST).order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error("Could not load your tests.");
  return (data ?? []) as TestRow[];
}

async function addEvent(sellerId: string, experimentId: string, eventType: string, actor: string, metadata: Record<string, unknown>): Promise<void> {
  const { error } = await supabase.from("experiment_events").insert({ seller_id: sellerId, experiment_id: experimentId, event_type: eventType, actor, metadata, metrics_snapshot: {} });
  if (error) throw new Error("Could not save the record.");
}

// The person says they made a suggested change. The numbers before it are saved, so it can be checked and undone.
// For a change the app prepared itself, when there is no matching suggestion to take the pass mark from.
export type OwnChange = { sku: string | null; problem: string; action: string; passMark: string; days: number; previousBullets?: string };

export async function startTest(sellerId: string, input: { asin: string; kind: string; changed: string; previous: string; own?: OwnChange }): Promise<void> {
  const changed = input.changed.trim().slice(0, 500);
  const previous = input.previous.trim().slice(0, 1000);
  if (!changed || !previous) throw new LoopError(400, "Write what you changed and what was there before.");
  const decisions = await getDecisions(sellerId);
  const found = decisions.proposals.find((p) => p.asin === input.asin && p.kind === input.kind && p.needed);
  const proposal = found ?? (input.own ? { ...input.own, productName: null, needed: null } : null);
  if (!proposal) throw new LoopError(400, "This suggestion is no longer current. Reload the page.");
  if ((await readTests(sellerId)).some((t) => t.asin === input.asin && t.status === "RUNNING")) {
    throw new LoopError(409, "This product already has a change being tested. One change at a time.");
  }
  const today = indiaDay();
  const history = await getTestHistory(sellerId);
  const before = await windowStats(sellerId, input.asin, addDays(today, -30), addDays(today, -1));
  const { data, error } = await supabase.from("experiments").insert({
    seller_id: sellerId, engine_key: TEST, experiment_key: `p4:${input.asin}:${input.kind}`,
    experiment_type: input.kind === "ADS_LOSING" ? "PPC_BID_TEST" : "LISTING_CONTENT_TEST",
    name: `${proposal.problem}: ${proposal.productName ?? input.asin}`.slice(0, 200), experiment_name: proposal.problem,
    asin: input.asin, sku: proposal.sku, hypothesis: proposal.action, status: "RUNNING",
    start_date: today, end_date: addDays(today, proposal.days ?? 14),
    before_metrics: { ...before, kind: input.kind, changed, previous, previousBullets: input.own?.previousBullets, profitBeforeAds: history.profit.get(input.asin) ?? null, breakEvenAcos: history.breakEven.get(input.asin) ?? null },
    target_metrics: { passMark: proposal.passMark, needed: proposal.needed }
  }).select("id").single();
  if (error || !data) throw new Error("Could not start the test.");
  await addEvent(sellerId, data.id as string, "STARTED", "founder", { changed, previous });
}

// Judges every running test that has reached its date. Read and record only; nothing changes on Amazon.
export async function checkTests(sellerId: string) {
  const today = indiaDay();
  const out = [];
  for (const test of await readTests(sellerId)) {
    const before = test.before_metrics;
    let after = test.after_metrics;
    let { status, result_status: result, result_summary: summary } = test;
    let warning: string | null = null;
    if (status === "RUNNING") {
      // The day of the change is mixed, so counting starts the next day.
      after = await windowStats(sellerId, test.asin, addDays(test.start_date, 1), test.end_date);
      warning = earlyWarning(before, after);
      const complete = after.days >= Math.max(dayCount(test.start_date, test.end_date) - 1, 1);
      if (today > test.end_date && (complete || today > addDays(test.end_date, LATE_DATA_DAYS))) {
        const verdict = judge(before.kind, before, after, before.profitBeforeAds, before.breakEvenAcos);
        status = "COMPLETED"; result = verdict.result; summary = verdict.text;
        const { error } = await supabase.from("experiments").update({ status, result_status: result, result_summary: summary, after_metrics: after, updated_at: new Date().toISOString() }).eq("id", test.id).eq("status", "RUNNING");
        if (error) throw new Error("Could not save the result.");
        await addEvent(sellerId, test.id, "CHECKED", "system", { result, summary });
      }
    }
    out.push({
      id: test.id, asin: test.asin, sku: test.sku, name: test.name, status, result, summary, warning,
      startDate: test.start_date, endDate: test.end_date, changed: before.changed, previous: before.previous,
      passMark: test.target_metrics?.passMark ?? "", visitsSoFar: after?.visits ?? 0, unitsSoFar: after?.units ?? 0, undone: Boolean(test.after_metrics?.undone)
    });
  }
  return out;
}

const dayCount = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

// The person stopped a running test, or says they put a finished change back.
export async function closeTest(sellerId: string, id: string): Promise<void> {
  const test = (await readTests(sellerId)).find((t) => t.id === id);
  if (!test) throw new LoopError(404, "Test not found.");
  const patch = test.status === "RUNNING"
    ? { status: "CANCELLED", result_summary: "Stopped by you before the end date." }
    : { after_metrics: { ...(test.after_metrics ?? {}), undone: true } };
  const { error } = await supabase.from("experiments").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error("Could not update the test.");
  await addEvent(sellerId, id, test.status === "RUNNING" ? "STOPPED" : "UNDONE", "founder", {});
}

// Record-only trial: write down what the app would suggest doing, and do nothing.
async function trialLog(sellerId: string): Promise<{ id: string; created_at: string }> {
  const find = () => supabase.from("experiments").select("id, created_at").eq("seller_id", sellerId).eq("engine_key", TRIAL).order("created_at", { ascending: true }).limit(1);
  const existing = await find();
  if (existing.error) throw new Error("Could not load the trial record.");
  if (existing.data?.length) return existing.data[0] as { id: string; created_at: string };
  const { error } = await supabase.from("experiments").insert({ seller_id: sellerId, engine_key: TRIAL, experiment_type: "OTHER", name: "Record-only trial log", experiment_name: "Record-only trial log", status: "PAUSED" });
  if (error) throw new Error("Could not start the trial record.");
  const made = await find();
  if (!made.data?.length) throw new Error("Could not start the trial record.");
  return made.data[0] as { id: string; created_at: string };
}

type TrialEvent = { id: string; created_at: string; metadata: { key: string; asin: string; problem: string; product: string; action: string; evidence: string; agree?: boolean } };

async function trialEvents(sellerId: string, logId: string): Promise<TrialEvent[]> {
  const { data, error } = await supabase.from("experiment_events").select("id, created_at, metadata").eq("seller_id", sellerId).eq("experiment_id", logId).order("created_at", { ascending: false }).limit(500);
  if (error) throw new Error("Could not load the trial record.");
  return (data ?? []) as TrialEvent[];
}

// Read only: has the two-week record-only trial ended?
export async function trialFinished(sellerId: string): Promise<boolean> {
  const { data, error } = await supabase.from("experiments").select("created_at").eq("seller_id", sellerId).eq("engine_key", "P4_TRIAL").order("created_at", { ascending: true }).limit(1);
  if (error || !data?.length) return false;
  return Math.floor((Date.parse(indiaDay()) - Date.parse(indiaDay(new Date(data[0].created_at as string)))) / 86400000) + 1 > TRIAL_DAYS;
}

export async function recordTrial(sellerId: string) {
  const log = await trialLog(sellerId);
  const day = Math.floor((Date.parse(indiaDay()) - Date.parse(indiaDay(new Date(log.created_at)))) / 86400000) + 1;
  let events = await trialEvents(sellerId, log.id);
  if (day <= TRIAL_DAYS) {
    const seen = new Set(events.map((e) => e.metadata.key));
    const decisions = await getDecisions(sellerId);
    let added = 0;
    for (const p of decisions.proposals.filter((x) => x.needed)) {
      const key = `${p.asin}|${p.kind}`;
      if (seen.has(key)) continue;
      await addEvent(sellerId, log.id, "WOULD_DO", "system", { key, asin: p.asin, problem: p.problem, product: p.productName ?? p.sku ?? p.asin, action: p.action, evidence: p.evidence });
      added += 1;
    }
    if (added) events = await trialEvents(sellerId, log.id);
  }
  return {
    day: Math.min(day, TRIAL_DAYS), days: TRIAL_DAYS, finished: day > TRIAL_DAYS, startDate: indiaDay(new Date(log.created_at)),
    entries: events.map((e) => ({ id: e.id, date: indiaDay(new Date(e.created_at)), problem: e.metadata.problem, product: e.metadata.product, action: e.metadata.action, evidence: e.metadata.evidence, agree: e.metadata.agree ?? null }))
  };
}

export async function reviewTrialEntry(sellerId: string, id: string, agree: boolean): Promise<void> {
  const log = await trialLog(sellerId);
  const entry = (await trialEvents(sellerId, log.id)).find((e) => e.id === id);
  if (!entry) throw new LoopError(404, "Record not found.");
  const { error } = await supabase.from("experiment_events").update({ metadata: { ...entry.metadata, agree } }).eq("id", id);
  if (error) throw new Error("Could not save your answer.");
}

export async function runLoopCheck(sellerId: string): Promise<string> {
  const tests = await checkTests(sellerId);
  const trial = await recordTrial(sellerId);
  return `Loop check: ${tests.filter((t) => t.status === "RUNNING").length} tests running, trial day ${trial.day} of ${trial.days}.`;
}

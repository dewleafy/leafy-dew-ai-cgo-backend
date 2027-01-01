// Automatic ad care: once a day, block wasted searches, pause ads that sell nothing and lower bids
// that lose money. It never raises a bid or a budget. Every change is recorded first and can be undone.
import { supabase } from "../../db/supabase";
import { logger } from "../../utils/logger";
import { readTargetBids, writeTargetBid } from "../amazon-ads/amazon-ads-bids.client";
import { addNegativeKeyword, addNegativeProduct, productAdEnabled, removeNegativeKeyword, removeNegativeProduct, setProductAdState } from "../amazon-ads/amazon-ads-writes.client";
import { candidates as bidCandidates } from "../loop/autobid.service";
import { LoopError } from "../loop/loop.service";
import { patchSafetyControlSettings } from "../safety-control/safety-control.service";
import { getScorecard } from "../scorecard/scorecard.service";
import { AdRow, Change, planChanges, RULES, SearchRow } from "./ad-care-math";

const KEY = "AD_CARE";
const indiaDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const daysAgo = (n: number) => indiaDay(new Date(Date.now() - n * 86400000));

type BidChange = { kind: "LOWER_BID"; key: string; label: string; evidence: string; spend: number; targetId: string; from: number; to: number };
export type AnyChange = Change | BidChange;
type Meta = AnyChange & { undoId?: string; problem?: string };
type Event = { id: string; event_type: string; created_at: string; metadata: Meta };

async function findRow(sellerId: string): Promise<{ id: string; on: boolean } | null> {
  const { data, error } = await supabase.from("experiments").select("id, before_metrics").eq("seller_id", sellerId).eq("engine_key", KEY).order("created_at", { ascending: true }).limit(1);
  if (error) throw new Error("Could not load automatic ad care.");
  return data?.[0] ? { id: data[0].id as string, on: (data[0].before_metrics as { switchedOn?: boolean })?.switchedOn === true } : null;
}

export async function adCareOn(sellerId: string): Promise<boolean> {
  return (await findRow(sellerId))?.on === true;
}

async function events(sellerId: string, id: string): Promise<Event[]> {
  const { data, error } = await supabase.from("experiment_events").select("id, event_type, created_at, metadata").eq("seller_id", sellerId).eq("experiment_id", id).order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error("Could not load the change record.");
  return (data ?? []) as Event[];
}

async function ppcLiveOn(sellerId: string): Promise<boolean> {
  const { data, error } = await supabase.from("safety_control_settings").select("live_execution_enabled, ppc_live_execution_enabled").eq("seller_id", sellerId).maybeSingle();
  // Both the master switch and "Ad changes" must be on.
  return !error && data?.live_execution_enabled === true && data?.ppc_live_execution_enabled === true;
}

async function allRows<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error("Could not load ad results.");
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

// What the rules would change now. Reads only.
async function plan(sellerId: string): Promise<{ changes: AnyChange[]; problem: string }> {
  const since = daysAgo(RULES.days);
  const protect = daysAgo(RULES.protectDays);
  const table = (name: string, columns: string) => supabase.from(name).select(columns).eq("seller_id", sellerId);
  const [searches, ads, sold, soldAdRows, card] = await Promise.all([
    allRows<SearchRow & { report_date: string }>((a, b) => table("amazon_ads_search_term_daily_metrics", "campaign_id, ad_group_id, campaign_name, search_term, clicks, cost, sales, orders, report_date").gte("report_date", since).order("id").range(a, b)),
    allRows<AdRow>((a, b) => table("amazon_ads_advertised_product_daily_metrics", "ad_id, ad_group_id, campaign_name, advertised_asin, advertised_sku, clicks, cost, sales, orders").gte("report_date", since).order("id").range(a, b)),
    allRows<{ search_term: string | null }>((a, b) => table("amazon_ads_search_term_daily_metrics", "search_term").gte("report_date", protect).gt("orders", 0).order("id").range(a, b)),
    allRows<{ ad_id: string | null }>((a, b) => table("amazon_ads_advertised_product_daily_metrics", "ad_id").gte("report_date", protect).gt("orders", 0).order("id").range(a, b)),
    getScorecard(sellerId, RULES.days)
  ]);
  const started = await supabase.from("experiment_events").select("metadata").eq("seller_id", sellerId).eq("metadata->>kind", "START_AD").eq("event_type", "CHANGED").limit(500);
  if (started.error) throw new Error("Could not load the change record.");
  const newest = searches.reduce((max, r) => (r.report_date > max ? r.report_date : max), "");
  if (!newest || newest < daysAgo(RULES.maxDataAgeDays)) return { changes: [], problem: "Ad results are too old to act on. Waiting for a fresh report." };

  const changes: AnyChange[] = planChanges({
    searches, ads,
    profitByAsin: new Map(card.products.flatMap((p) => (p.asin && p.adLimit !== null ? [[p.asin, p.adLimit] as [string, number]] : []))),
    soldTerms: new Set(sold.map((r) => String(r.search_term ?? "").trim().toLowerCase())),
    soldAds: new Set(soldAdRows.map((r) => String(r.ad_id))),
    startedAds: new Set((started.data ?? []).map((e) => String((e.metadata as { adId?: string }).adId)))
  });

  let problem = "";
  try {
    for (const c of await bidCandidates(sellerId)) {
      changes.push({ kind: "LOWER_BID", key: `bid|${c.targetId}`, targetId: c.targetId, from: c.from, to: c.to, spend: c.spend, evidence: c.evidence, label: `Lower the bid ₹${c.from} → ₹${c.to} on ${c.label}` });
    }
  } catch (error) {
    logger.warn("Ad care could not read bids.", { message: error instanceof Error ? error.message : "unknown" });
    problem = "Current bids could not be read from Amazon just now.";
  }
  // Biggest spend first, whatever the kind of change.
  return { changes: changes.sort((a, b) => b.spend - a.spend), problem };
}

// Not repeated once done or undone by the owner; a failed one waits a week.
function alreadyHandled(log: Event[]): Set<string> {
  return new Set(log.filter((e) => e.event_type !== "STOPPED").filter((e) => e.event_type !== "FAILED" || Date.now() - Date.parse(e.created_at) < RULES.retryDays * 86400000)
    .filter((e) => e.metadata.kind !== "LOWER_BID" || e.event_type === "UNDONE" || Date.now() - Date.parse(e.created_at) < RULES.retryDays * 86400000)
    .map((e) => e.metadata.key));
}

async function addEvent(sellerId: string, id: string, meta: Meta): Promise<string> {
  const { data, error } = await supabase.from("experiment_events").insert({ seller_id: sellerId, experiment_id: id, event_type: "SENDING", actor: "system", metadata: meta, metrics_snapshot: {} }).select("id").single();
  if (error) throw new Error("Could not record the change.");
  return data.id as string;
}
const mark = async (eventId: string, type: string, meta?: Meta) => {
  const { error } = await supabase.from("experiment_events").update(meta ? { event_type: type, metadata: meta } : { event_type: type }).eq("id", eventId);
  if (error) logger.warn("Could not update the change record.", { eventId, type });
};

async function send(sellerId: string, change: AnyChange): Promise<string | undefined> {
  if (change.kind === "LOWER_BID") {
    await writeTargetBid(sellerId, change.targetId, change.to);
    return undefined;
  }
  if (change.kind === "PAUSE_AD") {
    await setProductAdState(sellerId, change.adId, "PAUSED");
    return change.adId;
  }
  const where = { campaignId: change.campaignId, adGroupId: change.adGroupId };
  return change.kind === "NEGATIVE_KEYWORD"
    ? addNegativeKeyword(sellerId, { ...where, keywordText: change.value })
    : addNegativeProduct(sellerId, { ...where, asin: change.value });
}

let lastPlannedDay = "";

// Runs with the background sync, at most once a day.
export async function runAdCare(sellerId: string): Promise<string> {
  const row = await findRow(sellerId);
  if (!row?.on) return "Ad care: off.";
  if (!(await ppcLiveOn(sellerId))) return "Ad care: ad changes are switched off.";
  if (lastPlannedDay === indiaDay()) return "Ad care: already ran today.";
  const log = await events(sellerId, row.id);
  // Ads the owner started do not use up the daily limit.
  let left = RULES.perDay - log.filter((e) => indiaDay(new Date(e.created_at)) === indiaDay() && !String(e.metadata.kind).startsWith("START_AD")).length;
  if (left <= 0) return "Ad care: daily limit reached.";
  const { changes, problem } = await plan(sellerId);
  // With a problem (old data, bids unreadable) it looks again at the next sync.
  if (!problem) lastPlannedDay = indiaDay();
  const handled = alreadyHandled(log);
  let done = 0;
  let failed = 0;
  for (const change of changes) {
    if (left <= 0 || failed >= 2) break;
    if (handled.has(change.key)) continue;
    if (change.kind === "PAUSE_AD" && !(await productAdEnabled(sellerId, change.adId).catch(() => false))) continue;
    // Recorded before sending, so there is always a trace to undo.
    const eventId = await addEvent(sellerId, row.id, change);
    left -= 1;
    // Checked again before every change, so turning a switch off stops at once.
    if (!(await ppcLiveOn(sellerId)) || !(await adCareOn(sellerId))) { await mark(eventId, "STOPPED"); break; }
    try {
      const undoId = await send(sellerId, change);
      await mark(eventId, "CHANGED", { ...change, undoId });
      done += 1;
    } catch (error) {
      failed += 1;
      await mark(eventId, "FAILED", { ...change, problem: error instanceof Error ? error.message.slice(0, 300) : "unknown" });
    }
  }
  return `Ad care: ${done} change(s) made${failed ? `, ${failed} refused` : ""}.`;
}

// Used by sales recovery: pauses this product's running ads, recorded here so each can be undone.
export async function pauseSkuAds(sellerId: string, sku: string, reason: string): Promise<number> {
  const row = await findRow(sellerId);
  if (!row?.on || !(await ppcLiveOn(sellerId))) return 0;
  const { data, error } = await supabase.from("amazon_ads_advertised_product_daily_metrics").select("ad_id, campaign_name").eq("seller_id", sellerId).eq("advertised_sku", sku).gte("report_date", daysAgo(14)).limit(500);
  if (error) throw new Error("Could not load this product's ads.");
  const ads = new Map((data ?? []).filter((r) => r.ad_id).map((r) => [String(r.ad_id), String(r.campaign_name ?? "")]));
  // The same daily limit as the rest of ad care.
  const today = await supabase.from("experiment_events").select("id").eq("experiment_id", row.id).in("event_type", ["SENDING", "CHANGED"]).gte("created_at", `${indiaDay()}T00:00:00+05:30`);
  if (today.error) throw new Error("Could not check today's limit.");
  let paused = 0;
  for (const [adId, campaign] of ads) {
    if ((today.data ?? []).length + paused >= RULES.perDay) break;
    if (!(await productAdEnabled(sellerId, adId).catch(() => false))) continue;
    const change = { kind: "PAUSE_AD", key: `recovery|${adId}`, adId, label: `Pause the ad for ${sku} in ${campaign}`, evidence: reason, spend: 0 } as unknown as AnyChange;
    const eventId = await addEvent(sellerId, row.id, change);
    try { await setProductAdState(sellerId, adId, "PAUSED"); await mark(eventId, "CHANGED"); paused += 1; }
    catch (error) { await mark(eventId, "FAILED", { ...change, problem: error instanceof Error ? error.message.slice(0, 300) : "unknown" }); }
  }
  return paused;
}

// What happened in the week after an ad was paused, against the week before.
async function followUps(sellerId: string, log: Event[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const due = log.filter((e) => e.event_type === "CHANGED" && e.metadata.kind === "PAUSE_AD" && e.metadata.asin && Date.now() - Date.parse(e.created_at) >= 8 * 86400000);
  for (const e of due.slice(0, 10)) {
    const day = (offset: number) => indiaDay(new Date(Date.parse(e.created_at) + offset * 86400000));
    const { data, error } = await supabase.from("amazon_sp_sales_traffic").select("snapshot_date, sessions, units_ordered").eq("seller_id", sellerId).eq("child_asin", (e.metadata as { asin: string }).asin).gte("snapshot_date", day(-7)).lte("snapshot_date", day(7));
    if (error) continue;
    const sum = (from: string, to: string) => (data ?? []).filter((r) => r.snapshot_date >= from && r.snapshot_date <= to).reduce((a, r) => ({ visits: a.visits + Number(r.sessions ?? 0), units: a.units + Number(r.units_ordered ?? 0) }), { visits: 0, units: 0 });
    const before = sum(day(-7), day(-1));
    const after = sum(day(1), day(7));
    out.set(e.id, `Week before: ${before.units} sold, ${before.visits} visits. Week after: ${after.units} sold, ${after.visits} visits.`);
  }
  return out;
}

export async function getAdCare(sellerId: string, withPreview: boolean) {
  const row = await findRow(sellerId);
  const [live, log] = await Promise.all([ppcLiveOn(sellerId), row ? events(sellerId, row.id) : Promise.resolve([] as Event[])]);
  let preview: AnyChange[] | null = null;
  let problem = "";
  if (withPreview) {
    try {
      const p = await plan(sellerId);
      const handled = alreadyHandled(log);
      preview = p.changes.filter((c) => !handled.has(c.key));
      problem = p.problem;
    } catch (error) {
      logger.warn("Ad care preview failed.", { message: error instanceof Error ? error.message : "unknown" });
      problem = "The preview could not be prepared just now.";
    }
  }
  const after = await followUps(sellerId, log);
  return {
    on: Boolean(row?.on) && live, perDay: RULES.perDay, preview, problem,
    changes: log.slice(0, 30).map((e) => ({ id: e.id, status: e.event_type, date: indiaDay(new Date(e.created_at)), label: e.metadata.label, evidence: e.metadata.evidence, problem: e.metadata.problem ?? "", followUp: after.get(e.id) ?? "" }))
  };
}

export async function setAdCare(sellerId: string, switchedOn: boolean): Promise<void> {
  const row = await findRow(sellerId);
  const values = { before_metrics: { switchedOn }, status: switchedOn ? "RUNNING" : "PAUSED", updated_at: new Date().toISOString() };
  const saved = row
    ? await supabase.from("experiments").update(values).eq("id", row.id)
    : await supabase.from("experiments").insert({ seller_id: sellerId, engine_key: KEY, experiment_type: "OTHER", name: "Automatic ad care", experiment_name: "Automatic ad care", ...values });
  if (saved.error) throw new Error("Could not save.");
  // The owner's one switch also turns "Ad changes" (and, when turning on, the master switch) on or off.
  const patch = switchedOn ? { liveExecutionEnabled: true, ppcLiveExecutionEnabled: true } : { ppcLiveExecutionEnabled: false };
  await patchSafetyControlSettings({ sellerId, patch: { ...patch, actor: "founder", note: `Automatic ad care switched ${switchedOn ? "on" : "off"} by the owner.` } });
  lastPlannedDay = "";
}

export async function undoAdCare(sellerId: string, eventId: string): Promise<void> {
  const row = await findRow(sellerId);
  const event = row ? (await events(sellerId, row.id)).find((e) => e.id === eventId && e.event_type === "CHANGED") : undefined;
  if (!event) throw new LoopError(404, "That change was not found.");
  const m = event.metadata;
  if ((m.kind as string) === "START_AD") await setProductAdState(sellerId, (m as unknown as { adId: string }).adId, "PAUSED");
  else if (m.kind === "LOWER_BID") await writeTargetBid(sellerId, m.targetId, m.from);
  else if (m.kind === "PAUSE_AD") await setProductAdState(sellerId, m.adId, "ENABLED");
  else if (!m.undoId) throw new LoopError(400, "Remove this block in the Amazon Ads console; its number was not returned.");
  else if (m.kind === "NEGATIVE_KEYWORD") await removeNegativeKeyword(sellerId, m.undoId);
  else await removeNegativeProduct(sellerId, m.undoId);
  await mark(eventId, "UNDONE");
}

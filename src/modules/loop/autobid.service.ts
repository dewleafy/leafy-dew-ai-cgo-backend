import { supabase } from "../../db/supabase";
import { logger } from "../../utils/logger";
import { readTargetBids, writeTargetBid } from "../amazon-ads/amazon-ads-bids.client";
import { getScorecard } from "../scorecard/scorecard.service";
import { allOpen, LIMITS, lowerBid, type Locks } from "./autobid-math";
import { LoopError, trialFinished } from "./loop.service";

const KEY = "P4_AUTO";
const indiaDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
type Settings = { switchedOn: boolean; reviewedOn: string | null };
type Meta = { targetId: string; label: string; from: number; to: number; evidence: string };
type Event = { id: string; event_type: string; created_at: string; metadata: Meta };

const OFF: Settings = { switchedOn: false, reviewedOn: null };

async function findRow(sellerId: string): Promise<{ id: string; settings: Settings } | null> {
  const { data, error } = await supabase.from("experiments").select("id, before_metrics").eq("seller_id", sellerId).eq("engine_key", KEY).order("created_at", { ascending: true }).limit(1);
  if (error) throw new Error("Could not load the automatic step.");
  return data?.[0] ? { id: data[0].id as string, settings: data[0].before_metrics as Settings } : null;
}

// Created only when the owner first saves something. Opening a page writes nothing.
async function settingsRow(sellerId: string): Promise<{ id: string; settings: Settings }> {
  const row = await findRow(sellerId);
  if (row) return row;
  const made = await supabase.from("experiments").insert({ seller_id: sellerId, engine_key: KEY, experiment_type: "OTHER", name: "Automatic bid lowering", experiment_name: "Automatic bid lowering", status: "PAUSED", before_metrics: OFF }).select("id").single();
  if (made.error) throw new Error("Could not set up the automatic step.");
  return { id: made.data.id as string, settings: { ...OFF } };
}

async function events(sellerId: string, id: string): Promise<Event[]> {
  const { data, error } = await supabase.from("experiment_events").select("id, event_type, created_at, metadata").eq("seller_id", sellerId).eq("experiment_id", id).order("created_at", { ascending: false }).limit(300);
  if (error) throw new Error("Could not load the change record.");
  return (data ?? []) as Event[];
}

async function ppcLiveOn(sellerId: string): Promise<boolean> {
  const { data, error } = await supabase.from("safety_control_settings").select("ppc_live_execution_enabled").eq("seller_id", sellerId).maybeSingle();
  return !error && data?.ppc_live_execution_enabled === true;
}

async function locks(sellerId: string, settings: Settings): Promise<Locks> {
  return { trialFinished: await trialFinished(sellerId), reviewed: Boolean(settings.reviewedOn), switchedOn: settings.switchedOn, ppcLiveOn: await ppcLiveOn(sellerId) };
}

// Targets that are losing money, with the lower bid the rules allow. Reads Amazon; changes nothing.
export async function candidates(sellerId: string) {
  const since = indiaDay(new Date(Date.now() - LIMITS.days * 86400000));
  const [terms, ads, card] = await Promise.all([
    supabase.from("amazon_ads_search_term_daily_metrics").select("keyword_id, targeting, ad_group_id, campaign_name, clicks, cost, sales, orders").eq("seller_id", sellerId).gte("report_date", since).limit(5000),
    supabase.from("amazon_ads_advertised_product_daily_metrics").select("ad_group_id, advertised_asin").eq("seller_id", sellerId).gte("report_date", since).limit(5000),
    getScorecard(sellerId, LIMITS.days)
  ]);
  if (terms.error || ads.error) throw new Error("Could not load ad results.");
  const products = new Map<string, Set<string>>();
  for (const a of ads.data ?? []) {
    const set = products.get(String(a.ad_group_id)) ?? new Set<string>();
    set.add(String(a.advertised_asin));
    products.set(String(a.ad_group_id), set);
  }
  const targets = new Map<string, { adGroup: string; label: string; clicks: number; spend: number; sales: number; orders: number }>();
  for (const t of terms.data ?? []) {
    if (!t.keyword_id) continue;
    const id = String(t.keyword_id);
    const row = targets.get(id) ?? { adGroup: String(t.ad_group_id), label: `${t.targeting} in ${t.campaign_name}`, clicks: 0, spend: 0, sales: 0, orders: 0 };
    row.clicks += Number(t.clicks ?? 0); row.spend += Number(t.cost ?? 0); row.sales += Number(t.sales ?? 0); row.orders += Number(t.orders ?? 0);
    targets.set(id, row);
  }
  // Only ad groups with one product, so the profit per order is certain.
  const usable = [...targets].flatMap(([targetId, t]) => {
    const asins = [...(products.get(t.adGroup) ?? [])];
    const product = asins.length === 1 ? card.products.find((p) => p.asin === asins[0]) : undefined;
    return t.clicks >= LIMITS.minClicks && product?.profitBeforeAds && product.price ? [{ targetId, t, profit: product.profitBeforeAds, price: product.price, adLimit: product.adLimit }] : [];
  });
  const live = await readTargetBids(sellerId, usable.map((u) => u.targetId));
  return usable.flatMap((u) => {
    const now = live.find((l) => l.targetId === u.targetId);
    if (!now?.enabled) return [];
    const to = lowerBid({ bid: now.bid, clicks: u.t.clicks, orders: u.t.orders, spend: u.t.spend, sales: u.t.sales, profitPerOrder: u.profit, price: u.price, adLimit: u.adLimit });
    if (to === null) return [];
    const evidence = `${u.t.clicks} clicks, ${u.t.orders} orders, ₹${Math.round(u.t.spend)} spent, ₹${Math.round(u.t.sales)} sales in ${LIMITS.days} days`;
    return [{ targetId: u.targetId, label: u.t.label, from: now.bid, to, evidence, spend: u.t.spend }];
  }).sort((a, b) => b.spend - a.spend);
}

export async function getAutoStatus(sellerId: string, withPreview: boolean) {
  const row = await findRow(sellerId);
  const [open, log] = await Promise.all([locks(sellerId, row?.settings ?? OFF), row ? events(sellerId, row.id) : Promise.resolve([] as Event[])]);
  let preview: Awaited<ReturnType<typeof candidates>> | null = null;
  let previewError = "";
  if (withPreview) {
    try { preview = await candidates(sellerId); }
    catch (error) {
      logger.warn("Bid preview failed.", { message: error instanceof Error ? error.message : "unknown" });
      previewError = "Current bids could not be read from Amazon just now.";
    }
  }
  return {
    locks: open, active: allOpen(open), limits: LIMITS, preview, previewError,
    changes: log.map((e) => ({ id: e.id, type: e.event_type, date: indiaDay(new Date(e.created_at)), ...e.metadata }))
  };
}

export async function setAuto(sellerId: string, input: { reviewed?: boolean; switchedOn?: boolean }): Promise<void> {
  const row = await settingsRow(sellerId);
  const next: Settings = { ...row.settings };
  if (input.reviewed === true) {
    if (!(await trialFinished(sellerId))) throw new LoopError(400, "The two-week trial has not finished yet.");
    next.reviewedOn = indiaDay();
  }
  if (input.switchedOn === true) {
    if (!next.reviewedOn) throw new LoopError(400, "Review the finished trial first.");
    next.switchedOn = true;
  }
  if (input.switchedOn === false) next.switchedOn = false;
  const { error } = await supabase.from("experiments").update({ before_metrics: next, status: next.switchedOn ? "RUNNING" : "PAUSED", updated_at: new Date().toISOString() }).eq("id", row.id);
  if (error) throw new Error("Could not save.");
}

async function addEvent(sellerId: string, id: string, type: string, meta: Meta): Promise<string> {
  const { data, error } = await supabase.from("experiment_events").insert({ seller_id: sellerId, experiment_id: id, event_type: type, actor: "system", metadata: meta, metrics_snapshot: {} }).select("id").single();
  if (error) throw new Error("Could not record the change.");
  return data.id as string;
}
const mark = (eventId: string, type: string) => supabase.from("experiment_events").update({ event_type: type }).eq("id", eventId);

// Runs with the background sync. Does nothing at all unless every lock is open.
export async function runAutoBids(sellerId: string): Promise<string> {
  // Automatic ad care lowers bids itself; two steps must never change the same bid.
  const care = await supabase.from("experiments").select("before_metrics").eq("seller_id", sellerId).eq("engine_key", "AD_CARE").limit(1);
  if ((care.data?.[0]?.before_metrics as { switchedOn?: boolean } | undefined)?.switchedOn) return "Automatic bids: handled by ad care.";
  const row = await findRow(sellerId);
  if (!row?.settings.switchedOn) return "Automatic bids: off.";
  if (!allOpen(await locks(sellerId, row.settings))) return "Automatic bids: locked.";
  const log = await events(sellerId, row.id);
  const resting = new Set(log.filter((e) => Date.now() - Date.parse(e.created_at) < LIMITS.restDays * 86400000).map((e) => e.metadata.targetId));
  let left = LIMITS.perDay - log.filter((e) => indiaDay(new Date(e.created_at)) === indiaDay()).length;
  if (left <= 0) return "Automatic bids: daily limit reached.";
  let done = 0;
  for (const c of await candidates(sellerId)) {
    if (left <= 0) break;
    if (resting.has(c.targetId)) continue;
    // Recorded before sending, so the old bid is never lost.
    const eventId = await addEvent(sellerId, row.id, "SENDING", { targetId: c.targetId, label: c.label, from: c.from, to: c.to, evidence: c.evidence });
    left -= 1;
    try {
      // Checked again before every change, so turning either switch off stops at once.
      if (!(await ppcLiveOn(sellerId))) { await mark(eventId, "STOPPED"); break; }
      await writeTargetBid(sellerId, c.targetId, c.to);
      await mark(eventId, "CHANGED");
      done += 1;
    } catch {
      await mark(eventId, "FAILED");
    }
  }
  return `Automatic bids: ${done} lowered.`;
}

// Puts the old bid back. A direct request from the owner, so it works even when the step is off.
export async function undoAutoBid(sellerId: string, eventId: string): Promise<void> {
  const row = await settingsRow(sellerId);
  const change = (await events(sellerId, row.id)).find((e) => e.id === eventId && (e.event_type === "CHANGED" || e.event_type === "SENDING"));
  if (!change) throw new LoopError(404, "That change was not found.");
  await writeTargetBid(sellerId, change.metadata.targetId, change.metadata.from);
  await mark(eventId, "UNDONE");
}

// "Start a small ad" for a product nobody is seeing. Only ever run after the owner presses Approve.
// It adds the product to an existing automatic ad group, so no budget or bid is changed, and the change
// is recorded in the ad care list where it can be undone (which pauses the ad).
import { supabase } from "../../db/supabase";
import { adCareOn } from "../ad-care/ad-care.service";
import { createProductAd } from "../amazon-ads/amazon-ads-writes.client";
import { LoopError } from "../loop/loop.service";
import { loadRecoveryInputs } from "../money/recovery";
import { bestAutoGroup, GroupRow, pickAdStarts } from "./ad-start-math";

const KEY = "AD_CARE";
const AUTO_TARGETS = ["close-match", "loose-match", "substitutes", "complements"];
const since = (days: number) => new Date(Date.now() - days * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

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

async function targetGroup(sellerId: string) {
  const [rows, auto] = await Promise.all([
    allRows<GroupRow>((a, b) => supabase.from("amazon_ads_advertised_product_daily_metrics").select("campaign_id, ad_group_id, campaign_name, orders").eq("seller_id", sellerId).gte("report_date", since(7)).order("id").range(a, b)),
    allRows<{ campaign_id: string | null }>((a, b) => supabase.from("amazon_ads_search_term_daily_metrics").select("campaign_id").eq("seller_id", sellerId).gte("report_date", since(30)).in("targeting", AUTO_TARGETS).order("id").range(a, b))
  ]);
  return bestAutoGroup(rows, new Set(auto.map((r) => String(r.campaign_id))));
}

export type AdStart = { sku: string; asin: string; name: string; groupName: string };

export async function adStartCandidates(sellerId: string, max: number): Promise<AdStart[]> {
  if (max <= 0) return [];
  const group = await targetGroup(sellerId);
  if (!group) return [];
  const [inputs, economics, shown, log] = await Promise.all([
    loadRecoveryInputs(sellerId),
    supabase.from("amazon_product_economics").select("sku, profit_status").eq("seller_id", sellerId).order("updated_at", { ascending: false }).limit(1000),
    allRows<{ advertised_sku: string | null }>((a, b) => supabase.from("amazon_ads_advertised_product_daily_metrics").select("advertised_sku").eq("seller_id", sellerId).gte("report_date", since(14)).order("id").range(a, b)),
    supabase.from("experiment_events").select("metadata").eq("seller_id", sellerId).in("metadata->>kind", ["PAUSE_AD", "START_AD"]).limit(1000)
  ]);
  if (economics.error || log.error) throw new Error("Could not load data for new ads.");
  // Already shown in ads, or an ad was paused or started for it before: left alone.
  const excluded = new Set<string>([...shown.map((r) => String(r.advertised_sku)), ...(log.data ?? []).map((r) => String((r.metadata as { sku?: string }).sku))]);
  // Only the newest cost record of each product counts.
  const newest = new Map<string, string>();
  for (const r of economics.data ?? []) if (!newest.has(String(r.sku))) newest.set(String(r.sku), String(r.profit_status));
  const passes = new Set([...newest].filter(([, status]) => status === "PASS").map(([sku]) => sku));
  return pickAdStarts(inputs, passes, excluded, max).map((i) => ({ sku: i.sku, asin: i.asin as string, name: i.name, groupName: group.name }));
}

async function careRow(sellerId: string): Promise<string> {
  const { data, error } = await supabase.from("experiments").select("id").eq("seller_id", sellerId).eq("engine_key", KEY).order("created_at", { ascending: true }).limit(1);
  if (error) throw new Error("Could not load the change record.");
  if (data?.[0]) return data[0].id as string;
  const made = await supabase.from("experiments").insert({ seller_id: sellerId, engine_key: KEY, experiment_type: "OTHER", name: "Automatic ad care", experiment_name: "Automatic ad care", status: "PAUSED", before_metrics: { switchedOn: false } }).select("id").single();
  if (made.error) throw new Error("Could not set up the change record.");
  return made.data.id as string;
}

export async function startAd(sellerId: string, sku: string): Promise<string> {
  const safety = await supabase.from("safety_control_settings").select("live_execution_enabled, ppc_live_execution_enabled").eq("seller_id", sellerId).maybeSingle();
  if (safety.error || safety.data?.live_execution_enabled !== true || safety.data?.ppc_live_execution_enabled !== true) throw new LoopError(400, "Ad changes are switched off, so the app cannot start the ad.");
  // The stop rule runs inside ad care, so an ad is only started while it is on.
  if (!(await adCareOn(sellerId))) throw new LoopError(400, "Switch Automatic ad care on first. It is what stops this ad if it spends without an order.");
  const group = await targetGroup(sellerId);
  if (!group) throw new LoopError(400, "No automatic ad campaign was found to add this product to.");
  const id = await careRow(sellerId);
  const meta = { kind: "START_AD", key: `start|${sku}`, sku, label: `Start an ad for ${sku} in ${group.name}`, evidence: "You approved it: no sales and not shown in ads." };
  // Recorded before sending, so there is always a trace.
  const added = await supabase.from("experiment_events").insert({ seller_id: sellerId, experiment_id: id, event_type: "SENDING", actor: "founder", metadata: meta, metrics_snapshot: {} }).select("id").single();
  if (added.error) throw new Error("Could not record the change.");
  try {
    const adId = await createProductAd(sellerId, { campaignId: group.campaignId, adGroupId: group.adGroupId, sku });
    await supabase.from("experiment_events").update({ event_type: "CHANGED", metadata: { ...meta, adId } }).eq("id", added.data.id);
  } catch (error) {
    // Kept under another kind, so a refused start can be offered again.
    const problem = error instanceof Error ? error.message.slice(0, 300) : "unknown";
    await supabase.from("experiment_events").update({ event_type: "FAILED", metadata: { ...meta, kind: "START_AD_REFUSED", problem } }).eq("id", added.data.id);
    throw new LoopError(400, `Amazon did not accept the ad. ${problem}`);
  }
  return "Ad started. You can undo it under Automatic ad care.";
}

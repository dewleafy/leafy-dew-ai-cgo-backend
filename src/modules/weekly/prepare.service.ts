// Prepares the weekly list without anyone pressing a button: fetches Amazon's search report and, when the
// owner has switched it on, writes new titles and bullet points. Writes drafts only; nothing is sent.
import { supabase } from "../../db/supabase";
import { logger } from "../../utils/logger";
import { getAmazonReports, requestAmazonReports } from "../brand-analytics/brand-analytics.service";
import { latestQueries } from "../brand-analytics/search-words.service";
import { checkDraftText } from "../listing-compliance/draft-checks";
import { generateListingDrafts } from "../listing-drafts/listing-drafts.service";
import { checkTests } from "../loop/loop.service";
import { patchSafetyControlSettings, getSafetyControlSettings } from "../safety-control/safety-control.service";
import { Candidate, pickForRewrite, REWRITES_PER_WEEK, reviewStart, TITLE_LIMIT } from "./week-math";
import { addListingItems, listingBusyAsins, type Item } from "./week.service";

const KEY = "WEEK_PREP";
const indiaDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
type State = { on: boolean; week?: string; askedOn?: string; triedOn?: string; done?: boolean; note?: string };

async function load(sellerId: string): Promise<{ id: string | null; state: State }> {
  const { data, error } = await supabase.from("experiments").select("id, before_metrics").eq("seller_id", sellerId).eq("engine_key", KEY).order("created_at", { ascending: true }).limit(1);
  if (error) throw new Error("Could not load the weekly writing step.");
  return data?.[0] ? { id: data[0].id as string, state: data[0].before_metrics as State } : { id: null, state: { on: false } };
}

async function store(sellerId: string, id: string | null, state: State): Promise<void> {
  const values = { before_metrics: state, status: state.on ? "RUNNING" : "PAUSED", updated_at: new Date().toISOString() };
  const saved = id
    ? await supabase.from("experiments").update(values).eq("id", id)
    : await supabase.from("experiments").insert({ seller_id: sellerId, engine_key: KEY, experiment_type: "OTHER", name: "Weekly writing", experiment_name: "Weekly writing", ...values });
  if (saved.error) throw new Error("Could not save.");
}

export async function getPrepare(sellerId: string) {
  const [{ state }, safety] = await Promise.all([load(sellerId), getSafetyControlSettings(sellerId)]);
  return { on: state.on && Boolean(safety?.aiCallsEnabled), note: state.note ?? "", perWeek: REWRITES_PER_WEEK };
}

let lastRun = 0;

export async function setPrepare(sellerId: string, on: boolean): Promise<void> {
  const { id, state } = await load(sellerId);
  await store(sellerId, id, { ...state, on, triedOn: undefined });
  // AI writing costs a little money, so the owner's switch here also turns "AI writing calls" on.
  if (on) await patchSafetyControlSettings({ sellerId, patch: { aiCallsEnabled: true, actor: "founder", note: "Weekly title writing switched on by the owner." } });
  lastRun = 0;
}

async function candidates(sellerId: string): Promise<Candidate[]> {
  const since = indiaDay(new Date(Date.now() - 30 * 86400000));
  const [listings, traffic, report] = await Promise.all([
    supabase.from("amazon_sp_listings").select("asin, sku, product_name").eq("seller_id", sellerId).eq("listing_status", "Active").limit(1000),
    supabase.from("amazon_sp_sales_traffic").select("child_asin, sessions").eq("seller_id", sellerId).gte("snapshot_date", since).limit(5000),
    latestQueries(sellerId).catch(() => null)
  ]);
  if (listings.error || traffic.error) throw new Error("Could not load your products.");
  const visits = new Map<string, number>();
  for (const r of traffic.data ?? []) visits.set(String(r.child_asin), (visits.get(String(r.child_asin)) ?? 0) + Number(r.sessions ?? 0));
  return (listings.data ?? []).filter((l) => l.asin && l.sku).map((l) => ({
    asin: String(l.asin), sku: String(l.sku), title: String(l.product_name ?? ""),
    visits: visits.get(String(l.asin)) ?? 0, searches: Boolean(report?.byAsin.get(String(l.asin))?.length)
  }));
}

async function latestDraft(sellerId: string, sku: string, type: "TITLE" | "BULLETS") {
  const { data, error } = await supabase.from("listing_optimization_drafts").select("id, current_value, proposed_value, metadata").eq("seller_id", sellerId).eq("sku", sku).eq("draft_type", type).eq("status", "DRAFTED").order("created_at", { ascending: false }).limit(1);
  if (error) throw new Error("Could not load listing drafts.");
  const d = data?.[0];
  const text = String(d?.proposed_value ?? "").trim();
  if (!d || !text) return null;
  // Text that fails the listing checks is never offered, not even to copy by hand.
  const knownFacts = (d.metadata as { knownFacts?: string } | null)?.knownFacts;
  if (checkDraftText({ draftType: type, text, knownFacts }).some((f) => f.severity === "BLOCKER")) return null;
  return { id: d.id as string, from: String(d.current_value ?? ""), to: text };
}

async function liveBullets(sellerId: string, sku: string): Promise<string> {
  const { data } = await supabase.from("amazon_listing_details").select("bullets:attributes->bullet_point").eq("seller_id", sellerId).eq("sku", sku).limit(1);
  const list = (data?.[0] as { bullets?: unknown } | undefined)?.bullets;
  return Array.isArray(list) ? list.map((e) => String((e as { value?: unknown })?.value ?? "").trim()).filter(Boolean).join("\n") : "";
}

async function item(sellerId: string, c: Candidate): Promise<Item | null> {
  const title = await latestDraft(sellerId, c.sku, "TITLE");
  if (!title || title.from.trim() !== c.title.trim() || title.to === c.title.trim()) return null;
  // Bullets are offered only when the current ones are known, so they can be put back.
  const [bullets, current] = await Promise.all([latestDraft(sellerId, c.sku, "BULLETS"), liveBullets(sellerId, c.sku)]);
  const withBullets = bullets && current ? bullets : null;
  const short = c.title.length > 60 ? `${c.title.slice(0, 60)}…` : c.title;
  return {
    key: `title:${title.id}`, mode: "YOU", type: "TITLE", draftId: title.id, asin: c.asin, sku: c.sku, kind: "NOT_BOUGHT", rank: 1e6 + c.visits, status: "OPEN",
    title: `New title${withBullets ? " and bullet points" : ""}: ${short}`,
    why: `${c.title.length > TITLE_LIMIT ? `The title is ${c.title.length} characters; Amazon's limit is ${TITLE_LIMIT}.` : "Buyers' search words can be added."} ${c.visits} visits in 30 days.`,
    what: "", button: "", oldText: c.title, newText: title.to,
    bulletsDraftId: withBullets?.id, oldBullets: withBullets ? current : undefined, newBullets: withBullets?.to
  };
}

async function writeItems(sellerId: string): Promise<Item[]> {
  const [all, tests, waiting] = await Promise.all([candidates(sellerId), checkTests(sellerId), listingBusyAsins(sellerId)]);
  const recent = tests.filter((t) => t.status === "RUNNING" || Date.now() - Date.parse(t.startDate) < 60 * 86400000).map((t) => t.asin);
  const items: Item[] = [];
  let attempts = 0;
  for (const c of pickForRewrite(all, new Set([...recent, ...waiting]))) {
    if (items.length >= REWRITES_PER_WEEK || attempts >= REWRITES_PER_WEEK * 2) break;
    attempts += 1;
    await generateListingDrafts(sellerId, { sku: c.sku, rewrite: true, types: ["TITLE", "BULLETS"] });
    const made = await item(sellerId, c);
    if (made) items.push(made);
  }
  return items;
}

// Runs with the background sync, at most once an hour.
export async function runWeeklyPrepare(sellerId: string): Promise<string> {
  if (Date.now() - lastRun < 3600000) return "Weekly writing: waiting.";
  lastRun = Date.now();
  const { id, state: saved } = await load(sellerId);
  const start = reviewStart(new Date());
  const week = indiaDay(start);
  const state: State = saved.week === week ? saved : { on: saved.on, week };
  const today = indiaDay();
  if (state.done) return "Weekly writing: done for this week.";

  try {
    // Asked once a day; later runs only collect what Amazon has finished.
    if (state.askedOn !== today) { state.askedOn = today; await requestAmazonReports(sellerId); }
    else await getAmazonReports(sellerId);
  } catch (error) {
    logger.warn("Search report was not fetched.", { message: error instanceof Error ? error.message : "unknown" });
  }

  const safety = await getSafetyControlSettings(sellerId);
  let summary = "Weekly writing: off.";
  if (state.on && safety?.aiCallsEnabled && state.triedOn !== today) {
    const report = await latestQueries(sellerId).catch(() => null);
    const fresh = Boolean(report && Date.parse(report.end) > start.getTime() - 14 * 86400000);
    // Give Amazon up to two days to send the report before writing without it.
    if (!fresh && Date.now() - start.getTime() < 2 * 86400000) summary = "Weekly writing: waiting for the search report.";
    else {
      state.triedOn = today;
      // Saved first, so a failure cannot make it pay for the same writing again today.
      await store(sellerId, id, state);
      const items = await writeItems(sellerId);
      if (items.length) await addListingItems(sellerId, items);
      state.done = items.length > 0;
      state.note = items.length ? `${items.length} new title(s) added on ${today}.` : `Nothing usable was written on ${today}. It tries again tomorrow.`;
      summary = `Weekly writing: ${state.note}`;
    }
  }
  const latest = await load(sellerId);
  await store(sellerId, latest.id, { ...state, on: latest.state.on });
  return summary;
}

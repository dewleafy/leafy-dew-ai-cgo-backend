import { supabase } from "../../db/supabase";
import { logger } from "../../utils/logger";
import { ensureActionLedgerAction } from "../action-ledger/action-ledger.service";
import { createActionForListingDraft } from "../listing-drafts/listing-drafts.service";
import { executeListingContentAction } from "../listing-execution/listing-execution.service";
import { closeTest, LoopError, startTest, checkTests, trialFinished } from "../loop/loop.service";
import { adCareOn } from "../ad-care/ad-care.service";
import { getAutoStatus } from "../loop/autobid.service";
import { getSafetyControlSettings } from "../safety-control/safety-control.service";
import { getDecisions } from "../scorecard/decide.service";
import { listSocialDrafts, updateSocialDraft } from "../social-drafts/social-drafts.service";
import { writeNextDrafts } from "../social-writer/social-writer.service";
import { extendCalendar } from "../social-writer/calendar.service";
import { adStartCandidates, AdStart, startAd } from "../ad-start/ad-start.service";
import { checkDraftText } from "../listing-compliance/draft-checks";
import { getAdRules } from "../money/money.service";
import { buildRecoveryPlans, loadRecoveryInputs } from "../money/recovery";
import { MAX_FAILURES, MAX_URGENT, pickItems, pickUrgent, reviewStart, Slow } from "./week-math";

// One short list a week. Nothing is sent anywhere until the owner presses a button on an item.
const KEY = "WEEK_LIST";
const indiaDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export type Item = {
  key: string;
  // APP: the app does it on approval. YOU: the owner does it in Seller Central, then says so.
  mode: "APP" | "YOU";
  type: "UNDO" | "TITLE" | "TEST" | "JOB" | "POSTS" | "BIDS" | "STUCK" | "SLOW" | "AD";
  title: string;
  why: string;
  what: string;
  button: string;
  rank: number;
  asin?: string;
  sku?: string;
  kind?: string;
  draftId?: string;
  bulletsDraftId?: string;
  oldBullets?: string;
  newBullets?: string;
  testId?: string;
  postIds?: string[];
  oldText?: string;
  newText?: string;
  askPrevious?: boolean;
  status: "OPEN" | "DONE" | "SKIPPED";
  note?: string;
};
type Snapshot = { id: string; items: Item[]; start: Date; urgentDay?: string };

async function liveListings(sellerId: string): Promise<boolean> {
  return Boolean((await getSafetyControlSettings(sellerId))?.listingLiveExecutionEnabled);
}

async function testMeta(sellerId: string) {
  const { data, error } = await supabase.from("experiments").select("id, asin, sku, result_status, before_metrics, after_metrics").eq("seller_id", sellerId).eq("engine_key", "P4_LOOP").order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error("Could not load your tests.");
  return (data ?? []) as Array<{ id: string; asin: string; sku: string | null; result_status: string | null; before_metrics: { kind: string; changed: string; previous: string; applied?: boolean; previousBullets?: string }; after_metrics: { undone?: boolean } | null }>;
}

async function newTitle(sellerId: string, sku: string) {
  const { data, error } = await supabase.from("listing_optimization_drafts").select("id, current_value, proposed_value, metadata").eq("seller_id", sellerId).eq("sku", sku).eq("draft_type", "TITLE").eq("status", "DRAFTED").order("created_at", { ascending: false }).limit(1);
  if (error) throw new Error("Could not load listing drafts.");
  const d = data?.[0];
  return d?.proposed_value && d.current_value && d.proposed_value !== d.current_value && !(d.metadata as { complianceBlocked?: boolean } | null)?.complianceBlocked
    ? { id: d.id as string, from: String(d.current_value), to: String(d.proposed_value) } : null;
}

async function build(sellerId: string): Promise<Item[]> {
  const [tests, meta, decisions, live, posts, trialDone, auto] = await Promise.all([
    checkTests(sellerId), testMeta(sellerId), getDecisions(sellerId), liveListings(sellerId),
    listSocialDrafts({ sellerId, status: "DRAFT", limit: 100 }), trialFinished(sellerId), getAutoStatus(sellerId, false)
  ]);
  const items: Item[] = [];
  const failures = (asin: string, kind: string) => meta.filter((t) => t.asin === asin && t.before_metrics.kind === kind && t.result_status === "LOST").length;

  // 1. Changes that made things worse come first.
  for (const t of tests.filter((x) => x.status === "COMPLETED" && x.result === "LOST" && !x.undone)) {
    const m = meta.find((x) => x.id === t.id);
    // An old text that fails today's checks (such as a long title) cannot be sent; the owner puts it back.
    const sendable = !checkDraftText({ draftType: "TITLE", text: m?.before_metrics.previous }).some((f) => f.severity === "BLOCKER");
    const app = Boolean(m?.before_metrics.applied) && live && sendable;
    items.push({
      key: `undo:${t.id}`, mode: app ? "APP" : "YOU", type: "UNDO", testId: t.id, asin: t.asin, sku: t.sku ?? undefined, rank: 1e12, status: "OPEN",
      title: `Put it back: ${t.name}`, why: t.summary ?? "The change did not work.", what: `Put back what was there before: ${t.previous}`,
      button: app ? "Approve: app puts it back" : "I put it back", oldText: t.changed, newText: t.previous, newBullets: m?.before_metrics.previousBullets
    });
  }

  // 2. Running tests stay untouched; then the next change for each product.
  const running = new Set(tests.filter((t) => t.status === "RUNNING").map((t) => t.asin));
  for (const p of decisions.proposals) {
    const name = p.productName ?? p.sku ?? p.asin;
    const base = { asin: p.asin, sku: p.sku ?? undefined, kind: p.kind, why: p.evidence, status: "OPEN" as const };
    if (running.has(p.asin)) continue;
    if (!p.needed) {
      items.push({ ...base, key: `job:${p.asin}:${p.kind}`, mode: "YOU", type: "JOB", rank: p.kind === "STOCK" ? 1e11 : p.kind === "COST" ? 2 : 1, title: `${p.problem}: ${name}`, what: p.action, button: "I did it" });
      continue;
    }
    const rank = 1000 + (p.expectedValue ?? 0);
    if (failures(p.asin, p.kind) >= MAX_FAILURES) {
      items.push({ ...base, key: `stuck:${p.asin}:${p.kind}`, mode: "YOU", type: "STUCK", rank, title: `Your decision needed: ${name}`, what: `${MAX_FAILURES} changes did not work for "${p.problem}". Think about the price, the pictures or the product itself.`, button: "I have decided" });
      continue;
    }
    const draft = p.kind === "NOT_CLICKED" && p.sku ? await newTitle(sellerId, p.sku) : null;
    if (draft) {
      items.push({ ...base, key: `title:${draft.id}`, mode: live ? "APP" : "YOU", type: "TITLE", draftId: draft.id, rank: rank + 1, title: `New title: ${name}`, what: live ? "The app sends the new title to Amazon." : "Copy the new title into Seller Central.", button: live ? "Approve: app changes it" : "I changed it", oldText: draft.from, newText: draft.to });
    } else {
      items.push({ ...base, key: `test:${p.asin}:${p.kind}`, mode: "YOU", type: "TEST", rank, title: `${p.problem}: ${name}`, what: p.action, button: "I did it", askPrevious: true });
    }
  }

  // 3. Social posts waiting, as one approval.
  const coming = posts.filter((p) => !p.plannedDate || p.plannedDate >= indiaDay());
  if (coming.length) {
    items.push({ key: `posts:${coming[0].id}`, mode: "APP", type: "POSTS", postIds: coming.map((p) => p.id), rank: 900, status: "OPEN", title: `${coming.length} social post(s) for this week`, why: "Planned posts wait for your approval.", what: "Approved posts go out on their planned day if automatic posting is on.", button: "Approve all", newText: coming.map((p) => `${p.plannedDate ?? ""} ${p.platform}: ${p.caption}`).join("\n\n") });
  }

  // 4. The one automatic step, once its trial is over.
  // Ad care lowers bids itself, so there is nothing to review when it is on.
  if (trialDone && !auto.locks.switchedOn && !(await adCareOn(sellerId))) {
    items.push({ key: "bids:review", mode: "YOU", type: "BIDS", rank: 950, status: "OPEN", title: "Automatic bid lowering is ready to review", why: "The two-week record-only trial has finished.", what: "Open Results, read what it would have done, then switch it on if you agree.", button: "I have reviewed it" });
  }
  return pickItems(items);
}

async function stored(sellerId: string, start: Date): Promise<Snapshot | null> {
  const { data, error } = await supabase.from("experiments").select("id, before_metrics").eq("seller_id", sellerId).eq("engine_key", KEY).eq("name", `Week ${indiaDay(start)}`).order("created_at", { ascending: true }).limit(1);
  if (error) throw new Error("Could not load this week's list.");
  if (!data?.[0]) return null;
  const saved = data[0].before_metrics as { items: Item[]; urgentDay?: string };
  return { id: data[0].id as string, items: saved.items, start, urgentDay: saved.urgentDay };
}

async function save(id: string, items: Item[], urgentDay?: string): Promise<void> {
  const { error } = await supabase.from("experiments").update({ before_metrics: { items, urgentDay }, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error("Could not save.");
}

let making: Promise<Snapshot> | null = null;

async function make(sellerId: string, start: Date): Promise<Snapshot> {
  try {
    await extendCalendar(sellerId);
  } catch (error) {
    logger.warn("The post calendar was not extended.", { message: error instanceof Error ? error.message : "unknown" });
  }
  // Write next week's posts first if none are waiting. A failure here never blocks the list.
  try {
    const waiting = await listSocialDrafts({ sellerId, status: "DRAFT", limit: 100 });
    if (!waiting.some((p) => (p.plannedDate ?? "") >= indiaDay())) await writeNextDrafts({ sellerId, days: 7, limit: 5 });
  } catch (error) {
    logger.warn("Weekly post drafts were not written.", { message: error instanceof Error ? error.message : "unknown" });
  }
  const items = await build(sellerId);
  const name = `Week ${indiaDay(start)}`;
  const { error } = await supabase.from("experiments").insert({ seller_id: sellerId, engine_key: KEY, experiment_type: "OTHER", name, experiment_name: name, status: "PAUSED", before_metrics: { items } });
  if (error) throw new Error("Could not save this week's list.");
  const made = await stored(sellerId, start);
  if (!made) throw new Error("Could not save this week's list.");
  return made;
}

// Products that already have a new title waiting in this week's list.
export async function listingBusyAsins(sellerId: string): Promise<string[]> {
  return (await current(sellerId)).items.filter((i) => i.type === "TITLE" || i.type === "UNDO").map((i) => String(i.asin));
}

// Adds prepared listing changes to this week's list: still at most five open, one change per product.
export async function addListingItems(sellerId: string, added: Item[]): Promise<void> {
  await current(sellerId);
  const week = await stored(sellerId, reviewStart(new Date()));
  if (!week) return;
  const finished = week.items.filter((i) => i.status !== "OPEN");
  const open = pickItems([...week.items.filter((i) => i.status === "OPEN" && i.type !== "SLOW" && i.type !== "AD"), ...added.filter((a) => !week.items.some((i) => i.key === a.key))]);
  // A prepared listing change replaces the general reminder for the same product.
  const urgent = week.items.filter((i) => i.status === "OPEN" && (i.type === "SLOW" || i.type === "AD") && !open.some((o) => o.asin && o.asin === i.asin));
  await save(week.id, [...urgent, ...open, ...finished], week.urgentDay);
}

// Wording follows the switch as it is now, not as it was when the item was written.
function asShown(item: Item, live: boolean): Item {
  if (item.type !== "TITLE") return item;
  return { ...item, mode: live ? "APP" : "YOU", what: live ? "The app sends the new text to Amazon." : "Copy the new text into Seller Central.", button: live ? "Approve: app changes it" : "I changed it" };
}

// Products marked done in the last two weekly lists are left alone for a while.
async function recentlyHandled(sellerId: string, weekName: string): Promise<string[]> {
  const { data, error } = await supabase.from("experiments").select("before_metrics").eq("seller_id", sellerId).eq("engine_key", KEY).neq("name", weekName).order("created_at", { ascending: false }).limit(2);
  if (error) throw new Error("Could not load earlier lists.");
  return (data ?? []).flatMap((r) => (r.before_metrics as { items: Item[] }).items).filter((i) => i.type === "SLOW" && i.status === "DONE").map((i) => String(i.sku));
}

async function slowProducts(sellerId: string): Promise<Slow[]> {
  const [inputs, rules, failed] = await Promise.all([
    loadRecoveryInputs(sellerId),
    getAdRules(sellerId),
    supabase.from("sales_recovery_plans").select("sku").eq("seller_id", sellerId).eq("status", "FAILED").gte("closed_at", new Date(Date.now() - 7 * 86400000).toISOString())
  ]);
  if (failed.error) throw new Error("Could not load recovery plans.");
  const gaveUp = new Set((failed.data ?? []).map((r) => r.sku as string));
  const bySku = new Map(inputs.map((i) => [i.sku, i]));
  return buildRecoveryPlans(inputs, rules).map((p) => ({
    sku: p.sku, asin: bySku.get(p.sku)?.asin ?? null, name: p.name, case: p.case, headline: p.headline, quantity: bySku.get(p.sku)?.quantity ?? null,
    problems: p.factors.filter((f) => f.status === "PROBLEM").map((f) => f.note).slice(0, 2), step: p.steps[0]?.action ?? "",
    gaveUp: gaveUp.has(p.sku) && p.case === "NEW_NO_SALES" ? "Seven days of the recovery plan passed with no order." : undefined
  }));
}

function slowItem(s: Slow): Item {
  const name = s.name.slice(0, 80);
  const base = { key: `slow:${s.sku}`, mode: "YOU" as const, type: "SLOW" as const, sku: s.sku, asin: s.asin ?? undefined, rank: 0, status: "OPEN" as const };
  if (s.gaveUp && s.case === "NEW_NO_SALES") return { ...base, title: `Keep selling this? ${name}`, why: s.gaveUp, what: "Pause its ad if one is running, then decide whether to keep selling it.", button: "I have decided" };
  return { ...base, title: `Urgent, sales slowing: ${name}`, why: [s.headline, ...s.problems].join(". ").replace(/\.\./g, "."), what: s.step, button: "I did it" };
}

// At most two new ads offered in a week, each needing its own Approve.
const MAX_AD_STARTS = 2;

function adItem(a: AdStart): Item {
  return {
    key: `ad:${a.sku}`, mode: "APP", type: "AD", sku: a.sku, asin: a.asin, rank: 0, status: "OPEN",
    title: `Start a small ad: ${a.name.slice(0, 80)}`,
    why: "No sale in 14 days and not shown in any ad. It still earns your minimum profit before ad cost.",
    what: `The app adds it to your automatic ad group in "${a.groupName}". No budget or bid is changed, but it can spend from that budget. Automatic ad care pauses it if it spends about ₹60 with no order, so keep that switch on.`,
    button: "Approve: app starts the ad"
  };
}

// Once a day: slow products join the list the day they are found, not only on Sunday.
async function addUrgent(sellerId: string, week: Snapshot): Promise<Snapshot> {
  const today = indiaDay();
  if (week.urgentDay === today) return week;
  try {
    const [slow, handled, tests] = await Promise.all([slowProducts(sellerId), recentlyHandled(sellerId, `Week ${indiaDay(week.start)}`), checkTests(sellerId)]);
    // Re-read, so a button pressed while this was loading is not undone.
    const latest = (await stored(sellerId, week.start)) ?? week;
    const finished = latest.items.filter((i) => i.status !== "OPEN");
    const others = latest.items.filter((i) => i.status === "OPEN" && i.type !== "SLOW" && i.type !== "AD");
    const used = new Set([
      ...handled,
      ...finished.flatMap((i) => [i.sku ?? "", i.asin ?? ""]),
      ...others.map((i) => i.asin ?? ""),
      ...tests.filter((t) => t.status === "RUNNING").map((t) => t.asin)
    ].filter(Boolean));
    // A failure here must not lose the rest of the list.
    const waitingAds = latest.items.filter((i) => i.status === "OPEN" && i.type === "AD");
    const offered = latest.items.filter((i) => i.type === "AD").length;
    const newAds = await adStartCandidates(sellerId, MAX_AD_STARTS - offered).then((list) => list.filter((a) => !used.has(a.sku) && !used.has(a.asin)).map(adItem)).catch((error) => {
      logger.warn("New ads could not be suggested.", { message: error instanceof Error ? error.message : "unknown" });
      return [] as Item[];
    });
    const ads = [...waitingAds, ...newAds];
    for (const a of ads) { used.add(a.sku as string); used.add(a.asin as string); }
    const items = [...pickUrgent(slow, used, MAX_URGENT).map(slowItem), ...ads, ...others, ...finished];
    await save(latest.id, items, today);
    return { ...latest, items, urgentDay: today };
  } catch (error) {
    logger.warn("Slow products were not added to the weekly list.", { message: error instanceof Error ? error.message : "unknown" });
    return week;
  }
}

let adding: Promise<Snapshot> | null = null;

async function current(sellerId: string): Promise<Snapshot> {
  const start = reviewStart(new Date());
  const found = await stored(sellerId, start);
  if (!found) making ??= make(sellerId, start).finally(() => { making = null; });
  const week = found ?? await (making as Promise<Snapshot>);
  if (week.urgentDay === indiaDay()) return week;
  adding ??= addUrgent(sellerId, week).finally(() => { adding = null; });
  return adding;
}

export async function getWeek(sellerId: string) {
  const week = await current(sellerId);
  const [live, tests] = await Promise.all([liveListings(sellerId), checkTests(sellerId)]);
  return {
    from: week.start.toISOString(), nextReview: new Date(week.start.getTime() + 7 * 86400000).toISOString(), liveListings: live, items: week.items.map((i) => (i.status === "OPEN" ? asShown(i, live) : i)),
    testsRunning: tests.filter((t) => t.status === "RUNNING").length,
    worked: tests.filter((t) => t.result === "WON").length,
    failed: tests.filter((t) => t.result === "LOST").length
  };
}

export async function runScheduledWeek(sellerId: string): Promise<string> {
  const week = await current(sellerId);
  return `Weekly list: ${week.items.filter((i) => i.status === "OPEN").length} waiting.`;
}

const busy = new Set<string>();

export async function actOnItem(sellerId: string, key: string, action: "approve" | "skip", previous = ""): Promise<string> {
  if (busy.has(key)) throw new LoopError(409, "Already working on this.");
  busy.add(key);
  try {
    const week = await current(sellerId);
    const item = week.items.find((i) => i.key === key);
    if (!item || item.status !== "OPEN") throw new LoopError(404, "This item is no longer waiting.");
    let note = "Skipped.";
    if (action === "approve") note = await carryOut(sellerId, asShown(item, await liveListings(sellerId)), previous.trim());
    item.status = action === "approve" ? "DONE" : "SKIPPED";
    item.note = note;
    await save(week.id, week.items, week.urgentDay);
    return note;
  } finally {
    busy.delete(key);
  }
}

async function markApplied(sellerId: string, asin: string): Promise<void> {
  const test = (await testMeta(sellerId)).find((t) => t.asin === asin);
  if (test) await supabase.from("experiments").update({ before_metrics: { ...test.before_metrics, applied: true } }).eq("id", test.id);
}

async function sendDraft(sellerId: string, draftId: string): Promise<void> {
  if (!(await liveListings(sellerId))) throw new LoopError(400, "Listing Content Live Execution is OFF, so the app cannot change the listing.");
  const { actionId } = await createActionForListingDraft(draftId);
  const result = await executeListingContentAction({ sellerId, actionId, actor: "founder" });
  if (result.mode !== "EXECUTED") throw new LoopError(400, result.message);
}

// Puts back what was there before a title that automatic mode sent.
export async function undoSentTitle(sellerId: string, key: string): Promise<string> {
  const { data, error } = await supabase.from("experiments").select("before_metrics").eq("seller_id", sellerId).eq("engine_key", KEY).order("created_at", { ascending: false }).limit(12);
  if (error) throw new Error("Could not load earlier lists.");
  const item = (data ?? []).flatMap((r) => (r.before_metrics as { items: Item[] }).items).find((i) => i.key === key && i.type === "TITLE" && i.status === "DONE");
  if (!item) throw new LoopError(404, "That change was not found.");
  const test = (await testMeta(sellerId)).find((t) => t.asin === item.asin && t.before_metrics.previous === item.oldText);
  if (!test) throw new LoopError(404, "The record of the old title was not found.");
  return carryOut(sellerId, { ...item, type: "UNDO", mode: "APP", testId: test.id, why: "You asked to undo it.", newText: item.oldText, newBullets: test.before_metrics.previousBullets }, "");
}

async function carryOut(sellerId: string, item: Item, previous: string): Promise<string> {
  if (item.type === "AD") return startAd(sellerId, item.sku as string);
  if (item.type === "POSTS") {
    for (const id of item.postIds ?? []) await updateSocialDraft(id, { status: "APPROVED" });
    return "Posts approved.";
  }
  if (item.type === "TITLE") {
    // Checked before sending, so nothing reaches Amazon that could not then be measured.
    if ((await checkTests(sellerId)).some((t) => t.asin === item.asin && t.status === "RUNNING")) throw new LoopError(409, "This product already has a change being tested. One change at a time.");
    let bullets = Boolean(item.bulletsDraftId);
    let warning = "";
    if (item.mode === "APP") {
      await sendDraft(sellerId, item.draftId as string);
      if (item.bulletsDraftId) {
        // The title is already live, so a refusal here is reported, not thrown.
        try { await sendDraft(sellerId, item.bulletsDraftId); }
        catch (error) { bullets = false; warning = ` The bullet points were not sent: ${error instanceof Error ? error.message : "unknown reason"}`; }
      }
    }
    await startTest(sellerId, {
      asin: item.asin as string, kind: item.kind as string, changed: `New title: ${item.newText}`, previous: item.oldText as string,
      own: { sku: item.sku ?? null, problem: "New title", action: "New title and bullet points", passMark: "Sales rate does not fall.", days: 28, previousBullets: bullets ? item.oldBullets : undefined }
    });
    if (item.mode === "APP") await markApplied(sellerId, item.asin as string);
    return (item.mode === "APP" ? "Sent to Amazon. Being measured now." : "Recorded. Being measured now.") + warning;
  }
  if (item.type === "TEST") {
    if (!previous) throw new LoopError(400, "Write what was there before, so it can be put back.");
    await startTest(sellerId, { asin: item.asin as string, kind: item.kind as string, changed: item.what, previous });
    return "Recorded. Being measured now.";
  }
  if (item.type === "UNDO") {
    if (item.mode === "APP") {
      if (!(await liveListings(sellerId))) throw new LoopError(400, "Listing Content Live Execution is OFF, so the app cannot change the listing.");
      const { row } = await ensureActionLedgerAction({
        sellerId, source: "LISTING_DRAFT_SYSTEM", sourceId: `undo:${item.testId}`, actionType: "LISTING_TITLE_DRAFT_REVIEW", entityType: "SKU", entityId: item.sku as string,
        sku: item.sku, asin: item.asin, title: "Put the old title back", summary: item.why, recommendedAction: "REVIEW_LISTING_DRAFT", riskLevel: "LOW", confidenceLabel: "HIGH",
        approvalTier: "TIER_2", requiresApproval: true, state: "WAITING_FOR_APPROVAL", approvalStatus: "PENDING",
        payload: { draftType: "TITLE", proposedValue: item.newText }, evidence: { testId: item.testId }, guardrails: {}
      });
      const result = await executeListingContentAction({ sellerId, actionId: row.id, actor: "founder" });
      if (result.mode !== "EXECUTED") throw new LoopError(400, result.message);
    }
    let warning = "";
    if (item.mode === "APP" && item.newBullets) {
      try {
        const { row } = await ensureActionLedgerAction({
          sellerId, source: "LISTING_DRAFT_SYSTEM", sourceId: `undo-bullets:${item.testId}`, actionType: "LISTING_BULLETS_DRAFT_REVIEW", entityType: "SKU", entityId: item.sku as string,
          sku: item.sku, asin: item.asin, title: "Put the old bullet points back", summary: item.why, recommendedAction: "REVIEW_LISTING_DRAFT", riskLevel: "LOW", confidenceLabel: "HIGH",
          approvalTier: "TIER_2", requiresApproval: true, state: "WAITING_FOR_APPROVAL", approvalStatus: "PENDING",
          payload: { draftType: "BULLETS", proposedValue: item.newBullets }, evidence: { testId: item.testId }, guardrails: {}
        });
        const result = await executeListingContentAction({ sellerId, actionId: row.id, actor: "founder" });
        if (result.mode !== "EXECUTED") warning = ` The old bullet points were not sent: ${result.message}`;
      } catch (error) {
        warning = ` The old bullet points were not sent: ${error instanceof Error ? error.message : "unknown reason"}`;
      }
    }
    await closeTest(sellerId, item.testId as string);
    return `Put back.${warning}`;
  }
  if (item.type === "SLOW") return "Noted. The app keeps watching this product.";
  return "Done.";
}

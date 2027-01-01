// Automatic mode: the app approves the safe items itself. It never starts an ad, raises a bid or budget,
// or changes a price; those still wait for the owner. One switch turns everything off.
import { supabase } from "../../db/supabase";
import { logger } from "../../utils/logger";
import { setAdCare } from "../ad-care/ad-care.service";
import { setAuto } from "../loop/autobid.service";
import { setAutopostMode } from "../social-autopost/social-autopost.service";
import { checkDraftText } from "../listing-compliance/draft-checks";
import { sendMainImage } from "../listing-execution/listing-image.service";
import { patchSafetyControlSettings } from "../safety-control/safety-control.service";
import { Entry, failedBefore, titleAllowance } from "./autopilot-math";
import { loadAutopilot, saveAutopilot } from "./autopilot-state";
import { setPrepare } from "./prepare.service";
import { actOnItem, getWeek, undoSentTitle, type Item } from "./week.service";

const message = (error: unknown) => (error instanceof Error ? error.message : "unknown reason");

export async function getAutopilot(sellerId: string) {
  const { state } = await loadAutopilot(sellerId);
  const undone = new Set(state.log.filter((e) => e.kind === "UNDONE").map((e) => e.ref));
  return { on: state.on, log: state.log.slice(-30).reverse().map((e) => ({ at: e.at, kind: e.kind, text: e.text, undo: e.kind === "TITLE_SENT" && !undone.has(e.ref) ? e.ref : undefined })) };
}

export async function undoAutopilotTitle(sellerId: string, key: string): Promise<void> {
  const result = await undoSentTitle(sellerId, key);
  const { id, state } = await loadAutopilot(sellerId);
  await saveAutopilot(sellerId, id, { on: state.on, log: [...state.log, { at: new Date().toISOString(), kind: "UNDONE", text: `Title put back. ${result}`, ref: key }] });
}

export async function setAutopilot(sellerId: string, on: boolean): Promise<void> {
  const { id, state } = await loadAutopilot(sellerId);
  // Saved first when stopping, so nothing more is sent even if a later step fails.
  await saveAutopilot(sellerId, id, { on, log: [...state.log, { at: new Date().toISOString(), kind: on ? "ON" : "OFF", text: on ? "Automatic mode switched on." : "Everything automatic switched off." }] });
  await setAdCare(sellerId, on);
  await patchSafetyControlSettings({
    sellerId,
    patch: { listingLiveExecutionEnabled: on, imageLiveExecutionEnabled: on, actor: "founder", note: `Automatic mode switched ${on ? "on" : "off"} by the owner.` }
  });
  await setPrepare(sellerId, on);
  if (!on) {
    // Stop everything also means the other automatic switches.
    await setAuto(sellerId, { switchedOn: false });
    await setAutopostMode("OFF", sellerId);
  }
}

// A new title goes by itself only when both texts pass every check with nothing to look at.
async function textsAreClean(sellerId: string, item: Item): Promise<boolean> {
  const ids = [item.draftId, item.bulletsDraftId].filter(Boolean) as string[];
  const { data, error } = await supabase.from("listing_optimization_drafts").select("id, draft_type, proposed_value, metadata").eq("seller_id", sellerId).in("id", ids);
  if (error || (data ?? []).length !== ids.length) return false;
  return (data ?? []).every((d) => {
    const meta = d.metadata as { knownFacts?: string; complianceBlocked?: boolean } | null;
    // Without the product's facts there is nothing to compare against, so the owner checks it.
    if (!meta?.knownFacts?.trim() || meta.complianceBlocked) return false;
    return checkDraftText({ draftType: String(d.draft_type), text: String(d.proposed_value), knownFacts: meta.knownFacts }).length === 0;
  });
}

// New photos the owner approved in Images that have not been sent yet.
async function approvedPicture(sellerId: string, log: Entry[]): Promise<{ id: string; sku: string } | null> {
  const since = log.find((e) => e.kind === "ON")?.at ?? new Date().toISOString();
  const { data, error } = await supabase.from("image_samples").select("id, sku").eq("seller_id", sellerId).eq("status", "APPROVED").gte("decided_at", since).order("decided_at", { ascending: true }).limit(20);
  if (error) return null;
  const done = new Set(log.filter((e) => e.kind === "PICTURE_SENT" || e.kind === "FAILED").map((e) => e.ref));
  return (data ?? []).find((s) => !done.has(s.id as string)) as { id: string; sku: string } | undefined ?? null;
}

let running = false;

// Runs with the background sync.
export async function runAutopilot(sellerId: string): Promise<string> {
  if (running) return "Automatic mode: already running.";
  running = true;
  try {
    const first = await loadAutopilot(sellerId);
    if (!first.state.on) return "Automatic mode: off.";
    const added: Entry[] = [];
    const note = (kind: string, text: string, ref?: string) => added.push({ at: new Date().toISOString(), kind, text, ref });
    const stillOn = async () => (await loadAutopilot(sellerId)).state.on;
    let titles = titleAllowance(first.state.log, new Date());

    const week = await getWeek(sellerId);
    for (const item of week.items) {
      if (item.status !== "OPEN" || item.mode !== "APP" || failedBefore(first.state.log, item.key)) continue;
      // AD items spend money, so they always wait for the owner.
      if (!["TITLE", "UNDO", "POSTS"].includes(item.type)) continue;
      if (item.type === "TITLE" && (titles <= 0 || !(await textsAreClean(sellerId, item)))) continue;
      if (!(await stillOn())) break;
      try {
        const result = await actOnItem(sellerId, item.key, "approve");
        if (item.type === "TITLE") { titles -= 1; note("TITLE_SENT", `${item.title}. ${result} Before: ${item.oldText}. Now: ${item.newText}`, item.key); }
        else note(item.type, `${item.title}. ${result}`, item.key);
      } catch (error) {
        note("FAILED", `${item.title}: ${message(error)}`, item.key);
        break;
      }
    }

    // One picture per run, so a problem shows before more follow.
    const picture = await approvedPicture(sellerId, first.state.log);
    if (picture && (await stillOn())) {
      try {
        const result = await sendMainImage(sellerId, picture.sku, picture.id);
        note("PICTURE_SENT", result, picture.id);
      } catch (error) {
        note("FAILED", `Main picture for ${picture.sku}: ${message(error)}`, picture.id);
      }
    }

    if (added.length) {
      // Re-read, so a Stop pressed during the run is kept.
      const latest = await loadAutopilot(sellerId);
      await saveAutopilot(sellerId, latest.id, { on: latest.state.on, log: [...latest.state.log, ...added] });
    }
    return `Automatic mode: ${added.filter((e) => e.kind !== "FAILED").length} done, ${added.filter((e) => e.kind === "FAILED").length} failed.`;
  } catch (error) {
    logger.warn("Automatic mode failed.", { message: message(error) });
    return "Automatic mode skipped.";
  } finally {
    running = false;
  }
}

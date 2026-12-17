import { cutAtWordBoundary, fitItemHighlights, itemHighlightsSendBlocker, titleAllowsItemHighlights, ITEM_HIGHLIGHTS_MAX } from "../src/modules/listing-drafts/item-highlights";
let failed = 0;
function t(name: string, ok: boolean) { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed++; }

const title = "Leafy Dew Wooden Wall Test Tube Planter";
t("keeps short comma phrases", fitItemHighlights("Handmade teak frame, 6 glass tubes, Easy wall mount", title) === "Handmade teak frame, 6 glass tubes, Easy wall mount");
t("drops a phrase already in the title", fitItemHighlights("wooden wall, Handmade teak frame", title) === "Handmade teak frame");
t("drops repeated phrases (case-insensitive)", fitItemHighlights("Teak frame, teak FRAME, 6 tubes", title) === "Teak frame, 6 tubes");
t("never exceeds 125 characters", (fitItemHighlights(Array.from({ length: 30 }, (_, i) => `phrase number ${i}`).join(", "), title) ?? "").length <= ITEM_HIGHLIGHTS_MAX);
t("cuts whole phrases only", !/phrase number \d$/.test("") && (fitItemHighlights(Array.from({ length: 30 }, (_, i) => `phrase number ${i}`).join(", "), title) ?? "").split(", ").every((p) => /^phrase number \d+$/.test(p)));
t("skips a phrase that is too long and keeps shorter later ones", fitItemHighlights(`${"x".repeat(130)}, Teak frame`, title) === "Teak frame");
t("strips bullets, numbering and trailing full stops", fitItemHighlights("- Teak frame.\n2) 6 glass tubes.", title) === "Teak frame, 6 glass tubes");
t("returns null for empty or unusable input", fitItemHighlights("", title) === null && fitItemHighlights(null, title) === null && fitItemHighlights("wooden wall", title) === null);
t("works without a title", fitItemHighlights("A, B", null) === "A, B");
t("title of 75 characters allows highlights", titleAllowsItemHighlights("x".repeat(75)));
t("title of 76 characters does not", !titleAllowsItemHighlights("x".repeat(76)));
t("missing title does not", !titleAllowsItemHighlights(null) && !titleAllowsItemHighlights("  "));
t("send: ok with a short live title", itemHighlightsSendBlocker("Teak frame, 6 tubes", "x".repeat(75)) === null);
t("send: blocked when live title is 76 characters", (itemHighlightsSendBlocker("Teak frame", "x".repeat(76)) ?? "").includes("76 characters"));
t("send: blocked when live title unreadable", itemHighlightsSendBlocker("Teak frame", null) !== null);
t("send: blocked when over 125", itemHighlightsSendBlocker("x".repeat(126), "Short title") !== null);
t("send: blocked when empty", itemHighlightsSendBlocker("  ", "Short title") !== null);
t("cut: short text unchanged", cutAtWordBoundary("Teak planter", 75) === "Teak planter");
const cutText = cutAtWordBoundary("Leafy Dew Wooden Wall Hanging Acrylic Test Tube Planter & Propagation Station | Set of 6", 75);
t("cut: at most 75 characters and ends on a whole word", cutText.length <= 75 && cutText === "Leafy Dew Wooden Wall Hanging Acrylic Test Tube Planter & Propagation");
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);

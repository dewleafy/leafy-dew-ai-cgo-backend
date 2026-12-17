import { checkListingCompliance, hasComplianceBlocker } from "../src/modules/listing-compliance/listing-compliance.rules";
let failed = 0;
function t(name: string, ok: boolean) { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed++; }
const codes = (x: ReturnType<typeof checkListingCompliance>) => x.map((f) => f.code);
t("clean title passes", checkListingCompliance({ draftType: "TITLE", text: "Leafy Dew Ceramic Planter Pot 6 inch with Drainage Hole" }).length === 0);
t("medical claim blocks", hasComplianceBlocker(checkListingCompliance({ draftType: "DESCRIPTION", text: "This pot cures plant disease" })));
t("price wording blocks", codes(checkListingCompliance({ draftType: "TITLE", text: "Planter 50% off today" })).includes("PRICE_OR_PROMO"));
t("invented BIS blocks", codes(checkListingCompliance({ draftType: "BULLETS", text: "BIS certified material" })).includes("UNVERIFIED_CERTIFICATION"));
t("known BIS allowed", !codes(checkListingCompliance({ draftType: "BULLETS", text: "BIS certified material", knownFacts: "Made of BIS certified material" })).includes("UNVERIFIED_CERTIFICATION"));
t("long title blocks", codes(checkListingCompliance({ draftType: "TITLE", text: "a ".repeat(120) })).includes("TITLE_TOO_LONG"));
t("76-character title blocks (Amazon limit is 75 since 27 July 2026)", codes(checkListingCompliance({ draftType: "TITLE", text: "x".repeat(76) })).includes("TITLE_TOO_LONG"));
t("exactly 75 characters passes", !codes(checkListingCompliance({ draftType: "TITLE", text: "x".repeat(75) })).includes("TITLE_TOO_LONG"));
t("old 190-character title now blocks", codes(checkListingCompliance({ draftType: "TITLE", text: ("word ").repeat(38).trim() })).includes("TITLE_TOO_LONG"));
t("126-character Item Highlights block", codes(checkListingCompliance({ draftType: "ITEM_HIGHLIGHTS", text: "x".repeat(126) })).includes("ITEM_HIGHLIGHTS_TOO_LONG"));
t("125-character Item Highlights pass", !codes(checkListingCompliance({ draftType: "ITEM_HIGHLIGHTS", text: "x".repeat(125) })).includes("ITEM_HIGHLIGHTS_TOO_LONG"));
t("sentence-style Item Highlights warn", codes(checkListingCompliance({ draftType: "ITEM_HIGHLIGHTS", text: "Holds plants well. Looks great on walls" })).includes("ITEM_HIGHLIGHTS_SENTENCES"));
t("empty text ok", checkListingCompliance({ draftType: "TITLE", text: "" }).length === 0);
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);

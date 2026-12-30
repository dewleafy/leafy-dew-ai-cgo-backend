import assert from "node:assert/strict";
import { bestAutoGroup, pickAdStarts } from "../src/modules/ad-start/ad-start-math";
import { planExtension } from "../src/modules/social-writer/calendar-math";
import { planChanges } from "../src/modules/ad-care/ad-care-math";
import { firstSuccess } from "../src/modules/amazon-ads/amazon-ads-writes.client";

const base = { asin: "B000000001", name: "x", quantity: 5, errorIssues: 0, imageCount: 5, ordersLast14: 0, orders60: 0 };
const all = [
  { ...base, sku: "ok" },
  { ...base, sku: "sold", asin: "B000000002", ordersLast14: 1 },
  { ...base, sku: "loss", asin: "B000000003" },
  { ...base, sku: "shown", asin: "B000000004" },
  { ...base, sku: "empty", asin: "B000000005", quantity: 1 },
  { ...base, sku: "twin" }
];
assert.deepEqual(pickAdStarts(all, new Set(["ok", "sold", "shown", "empty", "twin"]), new Set(["shown"]), 2).map((i) => i.sku), ["ok"]);
assert.deepEqual(pickAdStarts(all, new Set(["ok"]), new Set(), 0), []);

assert.equal(bestAutoGroup([{ campaign_id: "m", ad_group_id: "1", campaign_name: "manual", orders: 9 }, { campaign_id: "a", ad_group_id: "2", campaign_name: "auto", orders: 2 }], new Set(["a"]))?.adGroupId, "2");
assert.equal(bestAutoGroup([], new Set()), null);

const rows = [
  { planned_date: "2027-01-07", content_type: "Feed photo", title: "Evergreen" },
  { planned_date: "2027-01-13", content_type: "Greeting graphic + photo", title: "Festival" },
  { planned_date: "2027-01-14", content_type: "Reel", title: "Evergreen" }
];
const added = planExtension(rows, "2027-01-10");
assert.equal(added.find((r) => r.planned_date === "2027-02-04")?.content_type, "Feed photo");
assert.ok(added.every((r) => r.planned_date! > "2027-01-14" && !/greeting/i.test(r.content_type!)));
assert.deepEqual(planExtension(rows, "2026-12-01"), []);

const ad = { ad_id: "9", ad_group_id: "g", campaign_name: "c", advertised_asin: "B000000001", advertised_sku: "ok", clicks: 8, cost: 62, sales: 0, orders: 0 };
const none = { searches: [], ads: [ad], profitByAsin: new Map<string, number>(), soldTerms: new Set<string>(), soldAds: new Set<string>() };
assert.equal(planChanges(none).length, 0);
assert.equal(planChanges({ ...none, startedAds: new Set(["9"]) })[0]?.kind, "PAUSE_AD");

assert.throws(() => firstSuccess({ productAds: { error: [{ x: 1 }] } }, "productAds"));
console.log("ad start and calendar tests passed");

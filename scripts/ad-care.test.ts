import assert from "node:assert/strict";
import { AdRow, planChanges, SearchRow, spendLimit } from "../src/modules/ad-care/ad-care-math";

const search = (term: string, clicks: number, cost: number, orders = 0): SearchRow => ({ campaign_id: "c1", ad_group_id: "g1", campaign_name: "Auto", search_term: term, clicks, cost, sales: orders * 400, orders });
const ad = (id: string, clicks: number, cost: number, orders = 0): AdRow => ({ ad_id: id, ad_group_id: "g1", campaign_name: "Auto", advertised_asin: "B0AAAAAAAA", advertised_sku: "SKU1", clicks, cost, sales: orders * 400, orders });
const base = { profitByAsin: new Map([["B0AAAAAAAA", 140]]), soldTerms: new Set<string>(), soldAds: new Set<string>() };

const out = planChanges({
  ...base,
  searches: [search("wall hanging planters", 93, 211), search("Terrarium", 24, 48), search("test tube planter", 80, 300, 3), search("leafy dew pot", 60, 300), search("b0bbbbbbbb", 40, 160), search("cheap", 40, 90)],
  ads: [ad("1", 124, 202), ad("2", 124, 500, 1), ad("3", 10, 500)]
});
assert.deepEqual(out.map((c) => c.key), ["neg|g1|wall hanging planters", "ad|1", "neg|g1|b0bbbbbbbb"]);
assert.equal(out[2].kind, "NEGATIVE_PRODUCT");

assert.equal(planChanges({ ...base, soldTerms: new Set(["wall hanging planters"]), searches: [search("wall hanging planters", 93, 211)], ads: [] }).length, 0, "a term that has sold is never blocked");
assert.equal(planChanges({ ...base, soldAds: new Set(["1"]), searches: [], ads: [ad("1", 124, 202)] }).length, 0, "an ad that has sold is never paused");
assert.equal(spendLimit(["X"], new Map()), 150);
console.log("ad care tests passed");

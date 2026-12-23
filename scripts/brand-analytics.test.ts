import assert from "node:assert/strict";
import { asinList, lastFullMonth, lastFullWeek, readQueries, readRepeat } from "../src/modules/brand-analytics/brand-analytics-math";

const now = Date.parse("2026-12-23T12:00:00Z");
assert.deepEqual(lastFullMonth(now), { start: "2026-11-01", end: "2026-11-30" });
assert.deepEqual(lastFullMonth(Date.parse("2026-12-02T00:00:00Z")), { start: "2026-10-01", end: "2026-10-31" });
assert.deepEqual(lastFullWeek(now), { start: "2026-12-13", end: "2026-12-19" });
assert.equal(new Date("2026-12-13").getUTCDay(), 0);
assert.ok(asinList(Array.from({ length: 40 }, (_, i) => `B0000000${String(i).padStart(2, "0")}`)).length <= 200);
assert.equal(readRepeat({ dataByAsin: [{ asin: "A", orders: 4, uniqueCustomers: 3, repeatCustomersPctTotal: 0.25 }] })[0].repeatPct, 25);
assert.equal(readQueries({ dataByAsin: [{ asin: "A", searchQueryData: { searchQuery: "planter" }, purchaseData: { asinPurchaseCount: 2 } }] })[0].bought, 2);
console.log("brand analytics tests passed");

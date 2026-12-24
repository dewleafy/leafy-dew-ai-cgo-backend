import assert from "node:assert/strict";
import { classifyCase, fadingSignals, RecoveryInput, signalChange } from "../src/modules/money/recovery";

const base: RecoveryInput = { sku: "s", name: "n", asin: null, quantity: 3, price: 400, completeness: 90, errorIssues: 0, imageCount: 6, ordersLast14: 3, orders15to60: 9, ordersEver: 12, returns60: 0, orders60: 12, adImpr7: 0, adClicks7: 0, adCost7: 0, adOrders7: 0 };
const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString().slice(0, 10);
const days = Array.from({ length: 23 }, (_, i) => day(i + 1));
const mine = new Map(days.map((d, i) => [d, i >= 20 ? 2 : 20]));
assert.deepEqual(signalChange(mine, days, day(24)), { recent: 2, normal: 20 });
// Old data or too few days: say nothing.
assert.equal(signalChange(mine, days, "2027-01-15"), null);
assert.equal(signalChange(mine, days.slice(0, 8), day(9)), null);

const normal = { visits: 20, views: 500, clicks: 5 };
assert.equal(fadingSignals({ visits: 2, views: 450, clicks: 4 }, normal).length, 1);
assert.equal(fadingSignals({ visits: 0, views: 0, clicks: 0 }, { visits: 2, views: 20, clicks: 0 }).length, 0);
assert.equal(classifyCase({ ...base, recent: { visits: 2, views: 0, clicks: 0 }, normal: { visits: 20, views: 0, clicks: 0 } }), "FADING");
assert.equal(classifyCase(base), null);
assert.equal(classifyCase({ ...base, ordersEver: 0, ageDays: 2 }), null);
assert.equal(classifyCase({ ...base, ordersEver: 0, ageDays: 3 }), "NEW_NO_SALES");
console.log("recovery tests passed");

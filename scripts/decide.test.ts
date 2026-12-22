import assert from "node:assert/strict";
import { countReturns, decide, DecideInput, visitsNeeded } from "../src/modules/scorecard/decide-math";

// Plan document examples: 1% to 2% needs about 2,300 visits a side; 1% to 3% about 760.
assert.equal(visitsNeeded(0.01, 0.02), 2313);
assert.equal(visitsNeeded(0.01, 0.03), 765);
assert.equal(visitsNeeded(0.02, 0.01), null);

const base: DecideInput = { days: 30, daysWithVisits: 25, visits: 592, units: 8, allUnits: 20, impressions: 88846, clicks: 1066, adOrders: 11, adSpend: 2351.76, adSales: 4651.68, profitBeforeAds: 200.14, breakEvenAcos: 0.401, safeBid: 2.07, paidPerClick: 2.21, stock: 100, shippedUnits: 20, returnedUnits: 0 };
const kinds = (i: Partial<DecideInput>) => decide({ ...base, ...i }).map((p) => p.kind);
assert.deepEqual(kinds({}), ["NOT_BOUGHT", "ADS_LOSING"]);
assert.deepEqual(kinds({ stock: 0 }), ["STOCK"]);
assert.deepEqual(kinds({ stock: 3 }), ["STOCK"]);
assert.deepEqual(kinds({ profitBeforeAds: null }), ["COST"]);
assert.deepEqual(kinds({ profitBeforeAds: -5 }), ["PRICE"]);
assert.deepEqual(kinds({ returnedUnits: 4 }), ["RETURNS", "NOT_BOUGHT", "ADS_LOSING"]);
assert.deepEqual(kinds({ clicks: 100, adOrders: 0, adSales: 0, adSpend: 0, paidPerClick: null, safeBid: null }), ["NOT_CLICKED"]);
assert.deepEqual(kinds({ visits: 20, units: 0, impressions: 200, clicks: 3, adSpend: 5, safeBid: null }), ["NOT_SEEN"]);
// A large bid gap is closed by at most 30% at a time.
assert.match(decide({ ...base, safeBid: 0.5 })[1].action, /₹2\.21 to ₹1\.55/);
const row = { asin: "A", amazon_order_id: "1", quantity: 1 };
assert.equal(countReturns([row, row, row, { ...row, amazon_order_id: "old" }], new Set(["1|A"])).get("A"), 1);
console.log("decide tests passed");

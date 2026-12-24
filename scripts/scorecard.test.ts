import assert from "node:assert/strict";
import { adAllowance, breakEven, safeBid, wilson } from "../src/modules/scorecard/scorecard-math";

// Plan document example: 29 orders from 2,764 visits is 1.05%, between 0.73% and 1.50%.
const c = wilson(29, 2764)!;
assert.equal((c.rate * 100).toFixed(2), "1.05");
assert.equal((c.low * 100).toFixed(2), "0.73");
assert.equal((c.high * 100).toFixed(2), "1.50");
assert.equal(wilson(0, 0), null);
assert.equal(wilson(5, 3), null);
assert.equal(breakEven(140, 499)!.roas, 3.56);
assert.equal(breakEven(-10, 499)!.acos, 0);
assert.equal(breakEven(-10, 499)!.roas, null);
assert.equal(safeBid(1, 29, 150), null);
assert.equal(safeBid(10, 1000, 150)!.bid, 1.5);
assert.equal(safeBid(0, 100, 150)!.bid, 0);
console.log("scorecard tests passed");

// Margin rule.
assert.deepEqual(adAllowance({ profitBeforeAds: 140, productCost: 90, price: 499, unitsInWindow: 5 }), { limit: 50, stage: "SELLING" });
assert.deepEqual(adAllowance({ profitBeforeAds: 60, productCost: 90, price: 369, unitsInWindow: 9 }), { limit: 0, stage: "SELLING" });
assert.deepEqual(adAllowance({ profitBeforeAds: 140, productCost: 90, price: 499, unitsInWindow: 4 }), { limit: 99.8, stage: "NEW" });
assert.deepEqual(adAllowance({ profitBeforeAds: 40, productCost: 90, price: 499, unitsInWindow: 0 }), { limit: 40, stage: "NEW" });
assert.equal(adAllowance({ profitBeforeAds: 140, productCost: 0, price: 499, unitsInWindow: 9 }), null);

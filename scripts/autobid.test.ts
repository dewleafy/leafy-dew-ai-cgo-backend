import assert from "node:assert/strict";
import { allOpen, lowerBid } from "../src/modules/loop/autobid-math";

const open = { trialFinished: true, reviewed: true, switchedOn: true, ppcLiveOn: true };
assert.equal(allOpen(open), true);
for (const key of Object.keys(open)) assert.equal(allOpen({ ...open, [key]: false }), false, key);

const t = { bid: 5, clicks: 100, orders: 1, spend: 220, sales: 499, profitPerOrder: 150, price: 499 };
assert.equal(lowerBid(t), 3.5); // never more than 30% in one step
assert.equal(lowerBid({ ...t, bid: 1.6 }), 1.5); // down to the safe bid
assert.equal(lowerBid({ ...t, bid: 1.2 }), null); // already safe: never raised
assert.equal(lowerBid({ ...t, clicks: 10 }), null); // too little data
assert.equal(lowerBid({ ...t, spend: 100 }), null); // earning, leave it
assert.equal(lowerBid({ ...t, orders: 0, sales: 0, spend: 220, bid: 1.2 }), 1); // never under the floor
assert.equal(lowerBid({ ...t, bid: 1 }), null);
assert.equal(lowerBid({ ...t, profitPerOrder: -10 }), null);
console.log("autobid tests passed");

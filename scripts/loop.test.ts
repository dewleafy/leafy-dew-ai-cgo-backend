import assert from "node:assert/strict";
import { earlyWarning, judge, winRate, zScore, type WindowStats } from "../src/modules/loop/loop-math";

const w = (p: Partial<WindowStats>): WindowStats => ({ days: 30, visits: 1000, units: 10, impressions: 0, clicks: 0, adSpend: 0, adSales: 0, ...p });
assert.equal(winRate(0, 0), 0.5);
assert.equal(winRate(3, 4), 4 / 6);
assert.equal(zScore(1, 0, 1, 10), 0);
assert.equal(judge("NOT_BOUGHT", w({}), w({ units: 40 }), 100, null).result, "WON");
assert.equal(judge("NOT_BOUGHT", w({}), w({ units: 13 }), 100, null).result, "INCONCLUSIVE");
assert.equal(judge("NOT_BOUGHT", w({ units: 40 }), w({ units: 10 }), 100, null).result, "LOST");
assert.equal(judge("NOT_BOUGHT", w({}), w({ visits: 50, units: 5 }), 100, null).result, "INCONCLUSIVE");
// More buyers but much more ad money is not a win.
assert.equal(judge("NOT_BOUGHT", w({}), w({ units: 40, adSpend: 9000 }), 100, null).result, "LOST");
assert.equal(judge("ADS_LOSING", w({ adSpend: 500, adSales: 900 }), w({ clicks: 40, adSpend: 200, adSales: 1000 }), 100, 0.28).result, "WON");
assert.equal(judge("ADS_LOSING", w({ adSpend: 500, adSales: 900 }), w({ clicks: 40, adSpend: 400, adSales: 1000 }), 100, 0.28).result, "INCONCLUSIVE");
assert.equal(judge("ADS_LOSING", w({ adSpend: 500, adSales: 900 }), w({ clicks: 40, adSpend: 400, adSales: 0 }), 100, 0.28).result, "LOST");
assert.ok(earlyWarning(w({ days: 30, visits: 900 }), w({ days: 3, visits: 30 })));
assert.equal(earlyWarning(w({ days: 30, visits: 900 }), w({ days: 10, visits: 30 })), null);
console.log("loop tests passed");

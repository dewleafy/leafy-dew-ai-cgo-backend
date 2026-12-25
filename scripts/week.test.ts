import assert from "node:assert/strict";
import { pickForRewrite, pickItems, reviewStart, pickUrgent } from "../src/modules/weekly/week-math";

// Wednesday 23 Dec 2026, 23:00 India -> Sunday 20 Dec 18:00 India (12:30 UTC).
assert.equal(reviewStart(new Date("2026-12-23T17:30:00Z")).toISOString(), "2026-12-20T12:30:00.000Z");
// Sunday 5:59 pm still belongs to the week before; 6 pm starts the new one.
assert.equal(reviewStart(new Date("2026-12-27T12:29:00Z")).toISOString(), "2026-12-20T12:30:00.000Z");
assert.equal(reviewStart(new Date("2026-12-27T12:30:00Z")).toISOString(), "2026-12-27T12:30:00.000Z");
const items = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ key: `k${n}`, rank: n, asin: n > 5 ? "same" : `a${n}` }));
assert.deepEqual(pickItems(items).map((i) => i.key), ["k7", "k5", "k4", "k3", "k2"]);
const c = (asin: string, len: number, visits: number, searches = false) => ({ asin, sku: asin, title: "x".repeat(len), visits, searches });
assert.deepEqual(pickForRewrite([c("short", 60, 99), c("long", 120, 5), c("words", 60, 50, true), c("busy", 120, 80)], new Set(["busy"])).map((p) => p.asin), ["words", "long"]);
console.log("week tests passed");

{
  const s = (sku: string, c: string, extra = {}) => ({ sku, asin: `A${sku}`, name: sku, case: c, headline: c, problems: [], step: "x", quantity: 5, ...extra });
  const list = [s("new", "NEW_NO_SALES"), s("gave", "NEW_NO_SALES", { gaveUp: "no order" }), s("stop", "STOPPED_SELLING"), s("fade", "FADING"), s("out", "FADING", { quantity: 0 }), s("busy", "FADING")];
  const got = pickUrgent(list, new Set(["Abusy"])).map((x) => x.sku);
  if (got.join() !== "fade,stop,gave") throw new Error(`urgent picking wrong: ${got.join()}`);
}

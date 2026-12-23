import assert from "node:assert/strict";
import { compareWords, words } from "../src/modules/brand-analytics/search-words-math";

assert.deepEqual(words("Planters for the Home, glass"), ["planter", "home", "glass"]);
const out = compareWords("Glass planter for home", [
  { query: "hanging planters", volume: 100, seen: 5, clicks: 2, bought: 0 },
  { query: "glass planter", volume: 50, seen: 5, clicks: 1, bought: 0 }
]);
assert.deepEqual(out.missing, [{ word: "hanging", searches: 100, clicks: 2 }]);
assert.deepEqual(out.queries[1].missing, []);
console.log("search words tests passed");

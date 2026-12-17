import { BID_STEP_CAP_PERCENT, computeBidSuggestion, isNegativeCandidate, negativeCostLimit, NEGATIVE_COST_CEILING, NEGATIVE_COST_DEFAULT, NEGATIVE_COST_FLOOR, NEGATIVE_MIN_CLICKS } from "../src/modules/amazon-ads/ppc-bid-rules";

let pass = 0, fail = 0;
function check(label: string, cond: boolean, extra = "") { (cond ? pass++ : fail++); console.log((cond ? "PASS " : "FAIL ") + label + (extra ? "  -> " + extra : "")); }

// ---- computeBidSuggestion
// Real account example (17 Dec 2026): main ad product, average click cost Rs 2.21, ACOS 43.6%, break-even 28.3%.
let s = computeBidSuggestion({ cpc: 2.21, acos: 43.6, targetAcos: 28.3, breakEvenAcos: 28.3 });
check("cap applies: full fix 1.43, capped bid 1.55 (30% down)", !!s && s.fullFixBid === 1.43 && s.suggestedMaxBid === 1.55 && s.changePercent === -29.86, JSON.stringify(s));
check("break-even click cost for that term = 1.43 (same as full fix when target is break-even)", !!s && s.breakEvenCpc === 1.43);
s = computeBidSuggestion({ cpc: 10, acos: 24, targetAcos: 20, breakEvenAcos: 30 });
check("small gap: full fix (Rs 8.33) is inside the cap, so the suggestion reaches the target in one step", !!s && s.suggestedMaxBid === 8.33 && s.reachesTargetInOneStep === true, JSON.stringify(s));
check("break-even click cost = 10 x 30 / 24 = 12.5", !!s && s.breakEvenCpc === 12.5);
check("no break-even ACOS known -> breakEvenCpc is null", computeBidSuggestion({ cpc: 10, acos: 24, targetAcos: 20, breakEvenAcos: null })?.breakEvenCpc === null);
check("already within target -> no suggestion", computeBidSuggestion({ cpc: 10, acos: 20, targetAcos: 20, breakEvenAcos: 30 }) === null);
check("no sales (ACOS unknown) -> no suggestion", computeBidSuggestion({ cpc: 10, acos: null, targetAcos: 20, breakEvenAcos: 30 }) === null);
check("no clicks (click cost 0) -> no suggestion", computeBidSuggestion({ cpc: 0, acos: 40, targetAcos: 20, breakEvenAcos: 30 }) === null);
check("target ACOS of 0 or less -> no suggestion (would mean a zero bid)", computeBidSuggestion({ cpc: 10, acos: 40, targetAcos: 0, breakEvenAcos: 30 }) === null && computeBidSuggestion({ cpc: 10, acos: 40, targetAcos: -4, breakEvenAcos: 30 }) === null);
check("suggested bid is never above the current click cost", (() => { const x = computeBidSuggestion({ cpc: 5, acos: 21, targetAcos: 20, breakEvenAcos: 30 }); return !!x && x.suggestedMaxBid < 5; })());
check("step cap constant is 30", BID_STEP_CAP_PERCENT === 30);

// ---- negativeCostLimit
check("price 499 x break-even 28.3% = Rs 141.22", negativeCostLimit({ sellingPrice: 499, breakEvenAcos: 28.3 }) === 141.22, String(negativeCostLimit({ sellingPrice: 499, breakEvenAcos: 28.3 })));
check("tiny affordable spend is raised to the floor (Rs 50)", negativeCostLimit({ sellingPrice: 100, breakEvenAcos: 10 }) === NEGATIVE_COST_FLOOR);
check("huge affordable spend is held at the ceiling (Rs 300)", negativeCostLimit({ sellingPrice: 5000, breakEvenAcos: 40 }) === NEGATIVE_COST_CEILING);
check("missing price or break-even -> default Rs 100", negativeCostLimit({ sellingPrice: null, breakEvenAcos: 28 }) === NEGATIVE_COST_DEFAULT && negativeCostLimit({ sellingPrice: 499, breakEvenAcos: null }) === NEGATIVE_COST_DEFAULT && negativeCostLimit({ sellingPrice: 0, breakEvenAcos: 28 }) === NEGATIVE_COST_DEFAULT);

// ---- isNegativeCandidate
const limit = 141.22;
check("old rule would have blocked 8 clicks and Rs 17; new rule does not", !isNegativeCandidate({ clicks: 8, cost: 17, sales: 0, costLimit: limit }));
check("19 clicks with Rs 40 spend -> not yet", !isNegativeCandidate({ clicks: NEGATIVE_MIN_CLICKS - 1, cost: 40, sales: 0, costLimit: limit }));
check("20 clicks with no sale -> candidate", isNegativeCandidate({ clicks: NEGATIVE_MIN_CLICKS, cost: 40, sales: 0, costLimit: limit }));
check("4 clicks but Rs 59 spend (expensive ASIN target) is still below the Rs 141 limit -> not yet", !isNegativeCandidate({ clicks: 4, cost: 59, sales: 0, costLimit: limit }));
check("spend past the limit with few clicks -> candidate", isNegativeCandidate({ clicks: 6, cost: 150, sales: 0, costLimit: limit }));
check("any sale means never a negative candidate", !isNegativeCandidate({ clicks: 90, cost: 500, sales: 1, costLimit: limit }));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);

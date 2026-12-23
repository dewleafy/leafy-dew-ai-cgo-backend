import assert from "node:assert/strict";
import { adAction, channelReturn, ideaScore, unitEconomics } from "../src/modules/marketing/marketing-math";

assert.equal(ideaScore({ demand: 5, profit: 5, brandFit: 5, ease: 5 }), 5);
assert.equal(ideaScore({ demand: 4, profit: 2, brandFit: 1, ease: 1 }), 2.4);
assert.deepEqual(unitEconomics({ price: 799, landedCost: 300, fees: 220, returnsCost: 54, investment: 45000, monthlyUnits: 60 }), { perUnit: 225, breakEvenUnits: 200, paybackMonths: 3.33 });
assert.deepEqual(unitEconomics({ price: 100, landedCost: 90, fees: 20, returnsCost: 0, investment: 1000, monthlyUnits: 5 }), { perUnit: -10, breakEvenUnits: null, paybackMonths: null });
assert.equal(adAction({ clicks: 10, adSpend: 50, adSales: 0, breakEvenAcos: 0.3 }), "TOO_FEW");
assert.equal(adAction({ clicks: 50, adSpend: 100, adSales: 0, breakEvenAcos: 0.3 }), "CUT");
assert.equal(adAction({ clicks: 50, adSpend: 100, adSales: 500, breakEvenAcos: 0.3 }), "ROOM_TO_GROW");
assert.equal(adAction({ clicks: 50, adSpend: 100, adSales: 500, breakEvenAcos: null }), "NO_COST");
assert.deepEqual(channelReturn([{ clicks: 50, adSpend: 6000, adSales: 15980, breakEvenAcos: 0.282 }, { clicks: 5, adSpend: 100, adSales: 0, breakEvenAcos: null }]), { spend: 6000, contribution: 4506.36, ratio: 0.75 });
assert.equal(channelReturn([{ clicks: 4, adSpend: 9, adSales: 0, breakEvenAcos: 0.3 }]).ratio, null);
console.log("marketing tests passed");

import { forecastError, mixDrift, salesSplit } from "../src/modules/marketing/insights-math";
import { cleanValues, decisionSummary, RECORD_KINDS } from "../src/modules/marketing/records";

const kind = (key: string) => RECORD_KINDS.find((k) => k.key === key)!;
const today = "2026-12-23";
assert.throws(() => cleanValues(kind("RISK"), { name: "x" }), /Fill in/);
assert.throws(() => cleanValues(kind("RISK"), { name: "x", chance: "9", impact: "1", owner: "a", action: "b", review: today }), /Check the number/);
assert.match(kind("RISK").results({ chance: 4, impact: 4 }, today)[0], /16 of 25: High/);
assert.match(kind("FEEDBACK").results({ read: 10 }, today)[0], /Too few/);
assert.match(kind("LOYALTY").results({ repeat: 20, earn: 150, cost: 200 }, today)[0], /₹188/);
assert.match(kind("GROWTH").results({ gain: 10000, chance: 50, cost: 2000 }, today)[0], /₹3,000/);
assert.match(kind("PRICE_TEST").results({ oldPrice: 100, newPrice: 110, oldUnits: 100, newUnits: 80 }, today)[0], /-2/);
assert.match(kind("CALENDAR").results({ on: "2027-01-14" }, today)[0], /22 days/);
for (const k of RECORD_KINDS) assert.ok(k.fields.length, k.key);
assert.deepEqual(decisionSummary([{ carried: "Yes", reversed: "No" }, { carried: "No" }]), { total: 2, asPlanned: 0.5, reversed: 0 });

const day = (back: number) => new Date(Date.parse(today) - back * 86400000).toISOString().slice(0, 10);
const orders = Array.from({ length: 30 }, (_, i) => ({ id: String(i), day: day(i < 10 ? 5 : 40), amount: 100 }));
assert.equal(salesSplit(orders, today).driver, "NUMBER_OF_ORDERS");
assert.equal(salesSplit(orders.slice(0, 12), today).driver, null);
const steady = Array.from({ length: 60 }, (_, i) => ({ orderId: String(i), sku: "a", units: 1, day: day(i + 1) }));
assert.equal(forecastError(steady, today).wape, 0);
assert.equal(mixDrift(steady, today).psi, 0);
console.log("records and insights tests passed");
assert.match(kind("REVIEWS").results({ rating: 3.8, total: 40, low: 6, added: 2 }, today)[1], /under 4/);
assert.match(kind("SHARE").results({ own: 50, first: 50 }, today)[0], /50%/);
assert.match(kind("AD_LEVEL").results({ adChange: 50, salesFromAds: 10, price: -2, sales: 10000 }, today)[0], /10%.*₹1,000/);

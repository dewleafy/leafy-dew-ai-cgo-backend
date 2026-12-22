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

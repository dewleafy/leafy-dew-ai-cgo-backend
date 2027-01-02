// Tests the price and ad safety limits. Run: npx tsx scripts/price-ad-guard.test.ts
import assert from "node:assert/strict";
import { ProductEconomicsInput } from "../src/modules/product-economics/product-economics.types";
import { adPerOrderCap, checkAdSpendIncrease, checkPriceChange } from "../src/modules/price-ad-guard/price-ad-guard";

const economics = {
  sellerId: "default",
  sku: "TEST-SKU",
  sellingPrice: 499,
  landedCost: 100,
  packagingCost: 10,
  shippingFeeEstimate: 92,
  fulfillmentType: "easy_ship",
  weightKg: 0.3,
  otherFees: 0,
  hiddenOtherFee: 0,
  returnRatePercent: 0,
  returnRecoverable: true
} as unknown as ProductEconomicsInput;

function run() {
  // 1. Ad cap: 20% of price or Rs 50, whichever is lower; Rs 30 once the product has 5 orders in 14 days.
  assert.equal(adPerOrderCap({ sellingPrice: 499, ordersLast14Days: 0 }), 50);
  assert.equal(adPerOrderCap({ sellingPrice: 100, ordersLast14Days: 0 }), 20);
  assert.equal(adPerOrderCap({ sellingPrice: 499, ordersLast14Days: 5 }), 30);
  assert.equal(adPerOrderCap({ sellingPrice: 100, ordersLast14Days: 9 }), 20);

  // 2. Price change within 5% with no change today and enough profit: allowed.
  const ok = checkPriceChange({ economics, currentPrice: 499, proposedPrice: 510, minimumApprovedProfit: 0, changesToday: 0 });
  assert.equal(ok.allowed, true, ok.reasons.join(" | "));

  // 3. Step larger than 5%: blocked.
  const bigStep = checkPriceChange({ economics, currentPrice: 499, proposedPrice: 600, minimumApprovedProfit: 0, changesToday: 0 });
  assert.equal(bigStep.allowed, false);
  assert.ok(bigStep.reasons.some((r) => /limit is 5%/.test(r)));

  // 4. Second change on the same day: blocked.
  const twice = checkPriceChange({ economics, currentPrice: 499, proposedPrice: 510, minimumApprovedProfit: 0, changesToday: 1 });
  assert.equal(twice.allowed, false);
  assert.ok(twice.reasons.some((r) => /one change a day/.test(r)));

  // 5. Profit below the minimum approved profit: blocked, with the real numbers in the reason.
  const lowProfit = checkPriceChange({ economics, currentPrice: 499, proposedPrice: 510, minimumApprovedProfit: 100000, changesToday: 0 });
  assert.equal(lowProfit.allowed, false);
  assert.ok(lowProfit.reasons.some((r) => /below the minimum/.test(r)));

  // 6. Zero or negative price: blocked.
  const zero = checkPriceChange({ economics, currentPrice: 499, proposedPrice: 0, minimumApprovedProfit: 0, changesToday: 0 });
  assert.equal(zero.allowed, false);

  // 7. Ad spend increase that stays under the Rs 50 cap: allowed.
  const adOk = checkAdSpendIncrease({ sellingPrice: 499, adSpendPerOrder: 10, ordersLast14Days: 0, proposedIncreasePerOrder: 5 });
  assert.equal(adOk.allowed, true, adOk.reasons.join(" | "));

  // 8. Ad spend that would go above Rs 50 per order: blocked.
  const adOver = checkAdSpendIncrease({ sellingPrice: 499, adSpendPerOrder: 45, ordersLast14Days: 0, proposedIncreasePerOrder: 10 });
  assert.equal(adOver.allowed, false);

  // 9. Established product (5+ orders in 14 days): the Rs 30 cap applies.
  const adEstablished = checkAdSpendIncrease({ sellingPrice: 499, adSpendPerOrder: 25, ordersLast14Days: 5, proposedIncreasePerOrder: 10 });
  assert.equal(adEstablished.allowed, false);

  // 10. Ad spend already at the cap: no increase.
  const atCap = checkAdSpendIncrease({ sellingPrice: 499, adSpendPerOrder: 50, ordersLast14Days: 0, proposedIncreasePerOrder: 1 });
  assert.equal(atCap.allowed, false);

  console.log("price-ad-guard tests passed (10 checks)");
}

run();

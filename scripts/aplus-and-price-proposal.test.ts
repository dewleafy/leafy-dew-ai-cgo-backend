// Tests the A+ draft builder and the price-change proposal. Run: npx tsx scripts/aplus-and-price-proposal.test.ts
import assert from "node:assert/strict";
import { buildAplusDraft } from "../src/modules/aplus-content/aplus-draft-builder";
import { buildPriceChangeProposal } from "../src/modules/price-ad-guard/price-change-proposal";
import { ProductEconomicsInput } from "../src/modules/product-economics/product-economics.types";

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
  // A+ draft: refuses when facts are missing.
  const noFacts = buildAplusDraft({ productName: "", brand: "", bullets: [], description: "" });
  assert.equal(noFacts.ok, false);
  assert.equal(noFacts.document, null);
  assert.ok(noFacts.problems.length >= 3);

  // A+ draft: every text line in the draft is one of the supplied facts (nothing invented).
  const facts = {
    productName: "Test Tube Planter Set of 3",
    brand: "Leafy Dew",
    bullets: ["Holds three test tubes", "Wall mounted wood frame"],
    description: "Made from wood for indoor plants."
  };
  const good = buildAplusDraft(facts);
  assert.equal(good.ok, true, good.problems.join(" | "));
  const doc = good.document!;
  assert.equal(doc.contentType, "EMC");
  assert.equal(doc.locale, "en-US");
  const module = doc.contentModuleList[0].standardHeaderImageText;
  assert.equal(module.headline.value, facts.productName);
  const allowed = new Set([...facts.bullets, facts.description]);
  for (const line of module.body.textList) {
    assert.ok(allowed.has(line.value), `draft line not from facts: ${line.value}`);
  }

  // Price change that fails a limit: no approval-list row.
  const blocked = buildPriceChangeProposal({
    sellerId: "default",
    sku: "TEST-SKU",
    economics,
    currentPrice: 499,
    proposedPrice: 700,
    minimumApprovedProfit: 0,
    changesToday: 0
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.row, null);
  assert.ok(blocked.reasons.length > 0);

  // Price change that passes: a pending approval row that stores the old price for undo.
  const passed = buildPriceChangeProposal({
    sellerId: "default",
    sku: "TEST-SKU",
    economics,
    currentPrice: 499,
    proposedPrice: 510,
    minimumApprovedProfit: 0,
    changesToday: 0
  });
  assert.equal(passed.ok, true, passed.reasons.join(" | "));
  assert.equal(passed.row!.approval_status, "PENDING");
  assert.equal(passed.row!.requires_approval, true);
  assert.equal(passed.row!.state, "DRAFTED");
  assert.deepEqual(passed.row!.rollback_snapshot, { price: 499 });
  assert.equal(passed.row!.payload.proposedPrice, 510);

  console.log("A+ draft and price proposal tests passed (10 checks)");
}

run();

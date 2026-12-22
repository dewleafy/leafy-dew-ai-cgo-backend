import assert from "node:assert/strict";
import { goodsCost, netRevenueExGst, summariseSettlement, SettlementLine } from "../src/modules/order-economics/order-profit";

const line = (transaction_type: string, amount_type: string, amount_description: string, amount: number): SettlementLine => ({ transaction_type, amount_type, amount_description, amount });

// A normal delivered order, using the line names seen in real settlements.
const delivered = summariseSettlement([
  line("Order", "ItemPrice", "Principal", 380.51),
  line("Order", "ItemPrice", "Product Tax", 68.49),
  line("Order", "ItemFees", "Fixed closing fee", -23),
  line("Order", "ItemFees", "Fixed closing fee IGST", -4.14),
  line("AmazonFees", "Amazon Easy Ship Charges", "Base fee", -75),
  line("AmazonFees", "Amazon Easy Ship Charges", "Tax on fee - IGST", -13.5),
  line("Order", "ItemTCS", "TCS-IGST", -1.9)
]);
assert.equal(delivered.hasSale, true);
assert.equal(delivered.refunded, false);
assert.equal(delivered.amazonNet, 282.51); // 380.51 - 23 - 75

// Fully refunded: no sale left.
const refunded = summariseSettlement([
  line("Order", "ItemPrice", "Principal", 422.88),
  line("Order", "ItemPrice", "Product Tax", 76.12),
  line("Refund", "ItemPrice", "Principal", -422.88),
  line("Refund", "ItemPrice", "Product Tax", -76.12)
]);
assert.equal(refunded.refunded, true);
assert.equal(refunded.keptSaleExGst, 0);
assert.equal(refunded.amazonNet, 0);

// Shipping charged with no sale.
const shippingOnly = summariseSettlement([line("other-transaction", "other-transaction", "Amazon Easy Ship Charges", -75), line("other-transaction", "other-transaction", "MFNPostagePurchaseCompleteIGST", -13.5)]);
assert.equal(shippingOnly.hasSale, false);
assert.equal(shippingOnly.hasShippingCharge, true);
assert.equal(shippingOnly.amazonNet, -75);

// Cancellation charge is a cost without its GST.
const cancelled = summariseSettlement([line("Cancellation", "Amazon Fees", "Order Cancellation Charge", -568.85), line("Cancellation", "Amazon Fees", "OrderCancellationChargeIGST", -102.39)]);
assert.equal(cancelled.cancellationCharge, 568.85);

const costs = { landedCost: 90, packagingCost: 15, repackagingCost: 10, returnRecoverable: true };
assert.equal(goodsCost(costs, 1, true), 105);
assert.equal(goodsCost(costs, 1, false), 25);
assert.equal(goodsCost({ ...costs, returnRecoverable: false }, 2, false), 210);

assert.equal(netRevenueExGst(449, 68.49), 380.51);
assert.equal(netRevenueExGst(499, 0), 422.88);

console.log("order profit tests passed");

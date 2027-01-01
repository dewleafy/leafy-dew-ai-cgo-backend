import assert from "node:assert/strict";
process.env.SUPABASE_URL ??= "http://localhost";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test";

async function main() {
  const { calculateProductEconomics, gstToAddBack } = await import("../src/modules/product-economics/product-economics.service");
  const input = { sellingPrice: 449, landedCost: 100, packagingCost: 15, subCategory: "Home Decor", fulfillmentType: "easy_ship", weightKg: 0.5, returnRatePercent: 25, targetProfit: 110 };
  const now = calculateProductEconomics(input as never);
  // Sale without GST - cost - packaging - fees without GST - return reserve without GST.
  const expected = now.netRevenueBeforeGst! - 100 - 15 - now.totalAmazonFees - now.returnReservePerUnit;
  assert.ok(Math.abs(now.netProfitBeforeAds! - expected) < 0.011);
  assert.equal(now.nonAdCost, Math.round((100 + now.totalAmazonFees + now.returnReservePerUnit) * 100) / 100);

  // Correcting a row saved the old way gives the same profit as the new formula.
  const commission = 88.5;
  const fraction = 66.7 / 100;
  const oldReserve = Math.round(((fraction * (now.referralFee + now.closingFee + now.shippingFee + commission) + 10) * 0.25 / 0.75) * 100) / 100;
  const oldProfit = now.netRevenueBeforeGst! - 100 - 15 - now.totalAmazonFees - now.gstOnAmazonFees - oldReserve;
  const back = gstToAddBack({ sellingPrice: 449, gstOnFees: now.gstOnAmazonFees, returnReserve: oldReserve, referralFee: now.referralFee, closingFee: now.closingFee, shippingFee: now.shippingFee, penaltyFractionPercent: 66.7, lossPerReturn: 10, feeGstRatePercent: 18 });
  assert.ok(Math.abs(oldProfit + back.fromFees + back.fromReturns - now.netProfitBeforeAds!) < 0.03, `${oldProfit} ${JSON.stringify(back)} ${now.netProfitBeforeAds}`);
  console.log("gst profit tests passed", { profit: now.netProfitBeforeAds, fees: now.totalAmazonFees, reserve: now.returnReservePerUnit });
}
main().catch((error) => { console.error(error); process.exit(1); });

// Pure profit maths for one order (formula F3). No database access, so it can be tested directly.

export type SettlementLine = {
  transaction_type: string | null;
  amount_type: string | null;
  amount_description: string | null;
  amount: number | string | null;
};

export type SettlementSummary = {
  hasSale: boolean;
  hasShippingCharge: boolean;
  refunded: boolean;
  // Product price (before GST) kept after refunds and promotions.
  keptSaleExGst: number;
  payout: number;
  // Negative: tax withheld by Amazon. It is a credit, so it is added back.
  tcs: number;
  gstOnSale: number;
  // Negative: GST charged on Amazon fees. It is a credit, so it is added back.
  gstOnFees: number;
  cancellationCharge: number;
  // Payout after the three tax adjustments.
  amazonNet: number;
};

const r2 = (v: number) => Math.round(v * 100) / 100;

// GST that Amazon charges on its own fees. The seller claims it back, so it is never a cost or a profit.
export function isFeeGstLine(description: string): boolean {
  return /IGST|CGST|SGST|Tax on fee/i.test(description) && !/^TCS-/i.test(description);
}

export function summariseSettlement(lines: SettlementLine[]): SettlementSummary {
  const s = { hasSale: false, hasShippingCharge: false, refunded: false, keptSaleExGst: 0, payout: 0, tcs: 0, gstOnSale: 0, gstOnFees: 0, cancellationCharge: 0 };

  for (const line of lines) {
    const amount = Number(line.amount) || 0;
    const tx = line.transaction_type ?? "";
    const type = line.amount_type ?? "";
    const desc = line.amount_description ?? "";
    s.payout += amount;

    if (type === "ItemTCS" || /^TCS-/i.test(desc)) s.tcs += amount;
    else if (desc === "Product Tax" || desc === "Product tax discount") s.gstOnSale += amount;
    else if (isFeeGstLine(desc)) s.gstOnFees += amount;

    if (desc === "Principal" || desc === "Promo rebates") s.keptSaleExGst += amount;
    if (desc === "Principal" && tx === "Order") s.hasSale = true;
    if (desc === "Principal" && tx === "Refund") s.refunded = true;
    if (/Easy Ship/i.test(desc) || /Easy Ship/i.test(type)) s.hasShippingCharge = true;
    if (tx === "Cancellation") s.cancellationCharge -= amount;
  }

  return {
    ...s,
    keptSaleExGst: r2(s.keptSaleExGst),
    payout: r2(s.payout),
    tcs: r2(s.tcs),
    gstOnSale: r2(s.gstOnSale),
    gstOnFees: r2(s.gstOnFees),
    // GST on the cancellation charge is a credit, so only the charge itself is a cost.
    cancellationCharge: r2(s.cancellationCharge + Math.min(0, sumCancellationGst(lines))),
    amazonNet: r2(s.payout - s.tcs - s.gstOnSale - s.gstOnFees)
  };
}

function sumCancellationGst(lines: SettlementLine[]): number {
  return lines
    .filter((l) => l.transaction_type === "Cancellation" && /IGST|CGST|SGST/i.test(l.amount_description ?? ""))
    .reduce((total, l) => total + (Number(l.amount) || 0), 0);
}

export type UnitCosts = {
  landedCost: number;
  packagingCost: number;
  repackagingCost: number;
  returnRecoverable: boolean;
};

// Cost of the goods for a settled order. A sale loses the product and its packaging.
// If nothing was sold in the end (returned or undelivered), a re-sellable product only
// costs its packaging plus repacking.
export function goodsCost(costs: UnitCosts, quantity: number, sold: boolean): number {
  const perUnit = sold || !costs.returnRecoverable
    ? costs.landedCost + costs.packagingCost
    : costs.packagingCost + costs.repackagingCost;
  return r2(perUnit * quantity);
}

export function netRevenueExGst(revenueInclGst: number, itemTax: number, gstRatePercent = 18): number {
  if (itemTax > 0 && itemTax < revenueInclGst) return r2(revenueInclGst - itemTax);
  return r2(revenueInclGst / (1 + gstRatePercent / 100));
}

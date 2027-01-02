// Safety limits for price changes and ad spend increases. Pure functions: no database, no Amazon calls.
// The owner's own rules (from the brief):
//   - Price: never below the minimum approved profit; small steps; at most one change a day.
//   - Ads: about 20% of price per order, capped at Rs 50; Rs 30 once a product has 5 orders in 14 days.
// Any price change or spend increase still goes through owner approval before it reaches Amazon.
import { calculateProductEconomics } from "../product-economics/product-economics.service";
import { ProductEconomicsInput } from "../product-economics/product-economics.types";

export const PRICE_MAX_STEP_PERCENT = 5;
export const PRICE_MAX_CHANGES_PER_DAY = 1;
export const AD_SHARE_OF_PRICE_CAP = 0.2;
export const AD_PER_ORDER_CAP_RUPEES = 50;
export const AD_PER_ORDER_CAP_ESTABLISHED_RUPEES = 30;
export const AD_ESTABLISHED_ORDER_COUNT = 5;

export type GuardDecision = { allowed: boolean; reasons: string[] };

export function adPerOrderCap(input: { sellingPrice: number; ordersLast14Days: number }): number {
  const shareCap = input.sellingPrice * AD_SHARE_OF_PRICE_CAP;
  const fixedCap = input.ordersLast14Days >= AD_ESTABLISHED_ORDER_COUNT ? AD_PER_ORDER_CAP_ESTABLISHED_RUPEES : AD_PER_ORDER_CAP_RUPEES;
  return Math.round(Math.min(shareCap, fixedCap) * 100) / 100;
}

export function checkPriceChange(input: {
  economics: ProductEconomicsInput;
  currentPrice: number;
  proposedPrice: number;
  minimumApprovedProfit: number;
  changesToday: number;
}): GuardDecision {
  const reasons: string[] = [];
  const { currentPrice, proposedPrice, minimumApprovedProfit, changesToday } = input;

  if (!(proposedPrice > 0)) reasons.push("The new price must be more than zero.");
  if (currentPrice > 0 && proposedPrice > 0) {
    const stepPercent = (Math.abs(proposedPrice - currentPrice) / currentPrice) * 100;
    if (stepPercent > PRICE_MAX_STEP_PERCENT + 1e-9) {
      reasons.push(`The change is ${stepPercent.toFixed(1)}%. The limit is ${PRICE_MAX_STEP_PERCENT}% per change.`);
    }
  }
  if (changesToday >= PRICE_MAX_CHANGES_PER_DAY) {
    reasons.push("This product's price was already changed today. Only one change a day is allowed.");
  }
  if (proposedPrice > 0) {
    const profit = calculateProductEconomics({ ...input.economics, sellingPrice: proposedPrice }).netProfitBeforeAds;
    if (profit === null) {
      reasons.push("Profit cannot be worked out for this price yet. Fill in the product's cost first.");
    } else if (profit < minimumApprovedProfit) {
      reasons.push(`At ₹${proposedPrice} the profit before ads would be ₹${profit.toFixed(2)}, below the minimum of ₹${minimumApprovedProfit.toFixed(2)}.`);
    }
  }

  return { allowed: reasons.length === 0, reasons };
}

export function checkAdSpendIncrease(input: {
  sellingPrice: number;
  adSpendPerOrder: number;
  ordersLast14Days: number;
  proposedIncreasePerOrder: number;
}): GuardDecision {
  const reasons: string[] = [];
  const cap = adPerOrderCap({ sellingPrice: input.sellingPrice, ordersLast14Days: input.ordersLast14Days });
  if (!(input.sellingPrice > 0)) reasons.push("The selling price is needed before ad spend can be checked.");
  if (input.proposedIncreasePerOrder <= 0) reasons.push("The increase must be more than zero.");
  if (input.adSpendPerOrder >= cap) {
    reasons.push(`Ad spend is already ₹${input.adSpendPerOrder.toFixed(2)} per order, at or above the ₹${cap.toFixed(2)} cap.`);
  } else if (input.adSpendPerOrder + input.proposedIncreasePerOrder > cap) {
    reasons.push(`This would take ad spend to ₹${(input.adSpendPerOrder + input.proposedIncreasePerOrder).toFixed(2)} per order, above the ₹${cap.toFixed(2)} cap.`);
  }
  return { allowed: reasons.length === 0, reasons };
}

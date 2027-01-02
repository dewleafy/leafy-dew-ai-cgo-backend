// Turns a price change idea into an approval-list row, only when every safety limit passes.
// Building the row does NOT change the price on Amazon. The owner must approve it first, and
// the Amazon price update is a separate step that is not built yet.
import { ProductEconomicsInput } from "../product-economics/product-economics.types";
import { checkPriceChange } from "./price-ad-guard";

export type PriceChangeProposal = {
  ok: boolean;
  reasons: string[];
  row: null | {
    source: "PRICE_GUARD";
    action_type: "PRICE_CHANGE";
    entity_type: "SKU";
    entity_id: string;
    sku: string;
    title: string;
    summary: string;
    state: "DRAFTED";
    approval_status: "PENDING";
    requires_approval: true;
    risk_level: "MEDIUM";
    payload: { sku: string; currentPrice: number; proposedPrice: number };
    rollback_snapshot: { price: number };
    guardrails: { maxStepPercent: number; minimumApprovedProfit: number; changesToday: number };
  };
};

export function buildPriceChangeProposal(input: {
  sellerId: string;
  sku: string;
  economics: ProductEconomicsInput;
  currentPrice: number;
  proposedPrice: number;
  minimumApprovedProfit: number;
  changesToday: number;
}): PriceChangeProposal {
  const decision = checkPriceChange({
    economics: input.economics,
    currentPrice: input.currentPrice,
    proposedPrice: input.proposedPrice,
    minimumApprovedProfit: input.minimumApprovedProfit,
    changesToday: input.changesToday
  });
  if (!decision.allowed) return { ok: false, reasons: decision.reasons, row: null };

  return {
    ok: true,
    reasons: [],
    row: {
      source: "PRICE_GUARD",
      action_type: "PRICE_CHANGE",
      entity_type: "SKU",
      entity_id: input.sku,
      sku: input.sku,
      title: `Change price of ${input.sku} from ₹${input.currentPrice} to ₹${input.proposedPrice}`,
      summary: `Price ${input.currentPrice} to ${input.proposedPrice}. Passed the minimum profit, 5% step and one-change-a-day limits.`,
      state: "DRAFTED",
      approval_status: "PENDING",
      requires_approval: true,
      risk_level: "MEDIUM",
      payload: { sku: input.sku, currentPrice: input.currentPrice, proposedPrice: input.proposedPrice },
      rollback_snapshot: { price: input.currentPrice },
      guardrails: { maxStepPercent: 5, minimumApprovedProfit: input.minimumApprovedProfit, changesToday: input.changesToday }
    }
  };
}

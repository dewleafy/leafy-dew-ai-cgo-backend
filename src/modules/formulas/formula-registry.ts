// The formulas the closed loop uses, with stable IDs so every number can name its source.
export const FORMULA_REGISTRY = {
  F1: { name: "Funnel rates", formula: "CTR = clicks / impressions; CVR = orders / visits" },
  F3: { name: "True profit per order", formula: "Amazon payout - TCS credit back - GST on sale + GST credit on Amazon fees - product cost - packaging - ad cost" },
  F4: { name: "True total profit", formula: "Sum of F3 - ad spend not tied to a profit order - cancellation charges" },
  F5: { name: "Break-even ad cost", formula: "Break-even ACoS = profit before ads / price; break-even ROAS = 1 / ACoS" }
} as const;

export type FormulaId = keyof typeof FORMULA_REGISTRY;

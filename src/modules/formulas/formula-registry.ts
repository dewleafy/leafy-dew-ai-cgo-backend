// The formulas the closed loop uses, with stable IDs so every number can name its source.
export const FORMULA_REGISTRY = {
  F1: { name: "Funnel rates", formula: "CTR = clicks / impressions; CVR = orders / visits" },
  F3: { name: "True profit per order", formula: "Amazon payout - TCS credit back - GST on sale + GST credit on Amazon fees - product cost - packaging - ad cost" },
  F4: { name: "True total profit", formula: "Sum of F3 - ad spend not tied to a profit order - cancellation charges" },
  F2: { name: "How sure we are", formula: "Wilson 95% range: (p + z²/2n ± z·√(p(1−p)/n + z²/4n²)) / (1 + z²/n), z = 1.96" },
  F5: { name: "Break-even ad cost", formula: "Break-even ACoS = profit before ads / price; break-even ROAS = 1 / ACoS" },
  F6: { name: "Ad results", formula: "ACoS = ad spend / ad sales; ROAS = ad sales / ad spend; TACoS = ad spend / all sales" },
  BID: { name: "Safe bid", formula: "Share of ad clicks that buy x profit before ads per order" }
} as const;

export type FormulaId = keyof typeof FORMULA_REGISTRY;

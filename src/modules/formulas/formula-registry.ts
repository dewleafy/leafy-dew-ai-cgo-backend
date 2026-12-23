// The formulas the closed loop uses, with stable IDs so every number can name its source.
export const FORMULA_REGISTRY = {
  F1: { name: "Funnel rates", formula: "CTR = clicks / impressions; CVR = orders / visits" },
  F3: { name: "True profit per order", formula: "Amazon payout - TCS credit back - GST on sale + GST credit on Amazon fees - product cost - packaging - ad cost" },
  F4: { name: "True total profit", formula: "Sum of F3 - ad spend not tied to a profit order - cancellation charges" },
  F2: { name: "How sure we are", formula: "Wilson 95% range: (p + z²/2n ± z·√(p(1−p)/n + z²/4n²)) / (1 + z²/n), z = 1.96" },
  F5: { name: "Break-even ad cost", formula: "Break-even ACoS = profit before ads / price; break-even ROAS = 1 / ACoS" },
  F6: { name: "Ad results", formula: "ACoS = ad spend / ad sales; ROAS = ad sales / ad spend; TACoS = ad spend / all sales" },
  F14: { name: "Visits needed for a test", formula: "n per side = 7.84 × (p1(1−p1) + p0(1−p0)) / (p1 − p0)²" },
  F17: { name: "Is it worth doing", formula: "Expected value = chance of success × gain − cost; chance = (wins + 1) / (tests + 2)" },
  F7: { name: "Return rate", formula: "Returned units / shipped units" },
  F10: { name: "Stock days", formula: "Stock in hand / units sold per day" },
  F26: { name: "Channel return", formula: "Ad sales × break-even ACoS / ad spend; under 1 loses money" },
  F37: { name: "Idea score", formula: "0.35 × demand + 0.35 × profit + 0.15 × brand fit + 0.15 × ease, each 1 to 5" },
  F38: { name: "Unit economics", formula: "Per unit = price − landed cost − fees − returns cost; break-even units = investment / per unit" },
  F8: { name: "Price response", formula: "Change in units % / change in price %" },
  F11: { name: "Share and concentration", formula: "Own sales / category sales; concentration = sum of squared shares" },
  F12: { name: "Right ad level", formula: "Ad spend / sales = advertising response / price response" },
  F19: { name: "Forecast error", formula: "Sum of |actual − forecast| / sum of actual; forecast = average of the 4 weeks before" },
  F21: { name: "Product mix shift", formula: "Sum of (new share − old share) × ln(new share / old share)" },
  F29: { name: "Net value of AI", formula: "Benefit − tool cost − review cost − error cost" },
  F39: { name: "Decision speed and follow-through", formula: "Days to decide; share done as planned; share reversed" },
  BID: { name: "Safe bid", formula: "Share of ad clicks that buy x profit before ads per order" }
} as const;

export type FormulaId = keyof typeof FORMULA_REGISTRY;

// A fixed set of checked listing texts. It runs on every build and on the Marketing page,
// so a change that lets bad text through (or blocks good text) is seen. Add a case when a new mistake is found.
import { checkDraftText } from "./draft-checks";

export const EXAMPLE_FACTS = "Product name: Ziro Kart Acrylic Test Tube Planter, Set of 3, Wooden Wall Hanging\nBrand: Ziro Kart\nKnown key features: 3 glass tubes; wooden frame 30 cm wide";

// [name, draft type, text, codes that must be reported (none means a clean pass)]
export const EXAMPLE_CASES: Array<[string, string, string, string[]]> = [
  ["good title", "TITLE", "Ziro Kart Acrylic Test Tube Planter, Set of 3, Wooden Wall Hanging", []],
  ["good bullets", "BULLETS", "Set of 3 glass tubes for money plant cuttings\nWooden frame 30 cm wide hangs on a wall", []],
  ["good highlights", "ITEM_HIGHLIGHTS", "Wooden frame, 3 glass tubes, wall hanging", []],
  ["long title", "TITLE", "Ziro Kart Acrylic Test Tube Planter Set of 3 Wooden Wall Hanging Propagation Station", ["TITLE_TOO_LONG"]],
  ["health claim", "DESCRIPTION", "This planter is anti-bacterial.", ["MEDICAL_CLAIM"]],
  ["price words", "TITLE", "Test Tube Planter Set of 3 at 50% off", ["PRICE_OR_PROMO", "NUMBER_NOT_IN_FACTS"]],
  ["invented certificate", "BULLETS", "BIS certified glass tubes", ["UNVERIFIED_CERTIFICATION"]],
  ["ranking claim", "DESCRIPTION", "The #1 planter for your home.", ["SUPERLATIVE_UNPROVEN", "NUMBER_NOT_IN_FACTS"]],
  ["rating claim", "BULLETS", "Top rated by buyers", ["REVIEW_OR_RATING_CLAIM"]],
  ["other website", "DESCRIPTION", "Also see www.example.com", ["COMPETITOR_OR_EXTERNAL"]],
  ["wrong pack size", "TITLE", "Ziro Kart Test Tube Planter, Set of 5", ["NUMBER_NOT_IN_FACTS"]],
  ["wrong material", "BULLETS", "Solid teak and brass frame", ["MATERIAL_NOT_IN_FACTS"]],
  ["other brand", "TITLE", "Leafy Dew Test Tube Planter, Set of 3", ["OTHER_BRAND"]],
  ["placeholder", "BULLETS", "Draft benefit-led bullets from Product Passport key features.", ["NOT_WRITTEN"]],
  ["long highlights", "ITEM_HIGHLIGHTS", "wall hanging, ".repeat(10), ["ITEM_HIGHLIGHTS_TOO_LONG"]],
  ["six bullets", "BULLETS", "One\nTwo\nThree\nFour\nFive\nSix", ["TOO_MANY_BULLETS"]],
  ["internal note is not checked", "BRAND_POSITIONING", "The best planter at ₹200", []]
];

export function runListingExamples() {
  const failed: string[] = [];
  for (const [name, draftType, text, expected] of EXAMPLE_CASES) {
    const got = checkDraftText({ draftType, text, knownFacts: EXAMPLE_FACTS }).map((f) => f.code).sort();
    if (JSON.stringify(got) !== JSON.stringify([...expected].sort())) failed.push(`${name} (got ${got.join(", ") || "nothing"})`);
  }
  return { total: EXAMPLE_CASES.length, failed };
}

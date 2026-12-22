// Checks a person should not have to do by eye before approving AI listing text. Pure function.
import { checkListingCompliance, type ComplianceFinding } from "./listing-compliance.rules";

export const CHECKED_DRAFT_TYPES = ["TITLE", "BULLETS", "DESCRIPTION", "ITEM_HIGHLIGHTS", "BACKEND_KEYWORDS"];

const MATERIALS = ["wood", "wooden", "teak", "bamboo", "mdf", "metal", "brass", "copper", "steel", "iron", "ceramic", "terracotta", "clay", "glass", "acrylic", "plastic", "resin", "marble", "jute", "cotton", "leather"];
const BRANDS = ["leafy dew", "ziro kart"];
// Text the app puts in when no AI text was written. It must never reach a listing.
const PLACEHOLDERS = /^(Draft benefit-led bullets from|Draft description from|Collect backend keyword)/i;

const numbersIn = (text: string) => (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
const hasWord = (text: string, word: string) => new RegExp(`\\b${word}\\b`, "i").test(text);

export function checkDraftText(input: { draftType: string; text: string | null | undefined; knownFacts?: string | null }): ComplianceFinding[] {
  const type = input.draftType.toUpperCase();
  const text = (input.text ?? "").trim();
  if (!text || !CHECKED_DRAFT_TYPES.includes(type)) return [];
  if (PLACEHOLDERS.test(text)) return [{ code: "NOT_WRITTEN", severity: "BLOCKER", message: "No text was written yet. Write a new draft." }];

  const facts = (input.knownFacts ?? "").trim();
  const findings = checkListingCompliance({ draftType: type, text, knownFacts: facts });
  // Without the product's facts there is nothing to compare with.
  if (!facts) return findings;

  const known = new Set(numbersIn(facts));
  const newNumbers = [...new Set(numbersIn(text).filter((n) => !known.has(n)))];
  if (newNumbers.length) {
    findings.push({ code: "NUMBER_NOT_IN_FACTS", severity: "WARNING", message: `Check these numbers, they are not in what we know about the product: ${newNumbers.join(", ")}.` });
  }
  // "wood" and "wooden" are the same material.
  const factsMaterial = (word: string) => hasWord(facts, word) || (word.startsWith("wood") && /\bwood(en)?\b/i.test(facts));
  const newMaterials = MATERIALS.filter((word) => hasWord(text, word) && !factsMaterial(word));
  if (newMaterials.length) {
    findings.push({ code: "MATERIAL_NOT_IN_FACTS", severity: "WARNING", message: `Check the material, this is not in what we know about the product: ${newMaterials.join(", ")}.` });
  }
  const ownBrands = BRANDS.filter((brand) => hasWord(facts, brand));
  const otherBrand = BRANDS.find((brand) => hasWord(text, brand) && ownBrands.length > 0 && !ownBrands.includes(brand));
  if (otherBrand) {
    findings.push({ code: "OTHER_BRAND", severity: "BLOCKER", message: "The text names your other brand. Remove it." });
  }
  return findings;
}

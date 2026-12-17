// Item Highlights helpers, kept as pure functions (no database, no AI) so they can be tested.
//
// Amazon's SP-API guide "Submit modular titles": from 27 July 2026 a listing has two title parts.
//   item_name            core product identity, up to 75 characters
//   title_differentiation  the "Item Highlights", up to 125 characters, comma-separated phrases
//                          (not full sentences), searchable, and not a repeat of the item name.
// Amazon only accepts title_differentiation when item_name is 75 characters or fewer.

/** Amazon attribute name for Item Highlights. */
export const ITEM_HIGHLIGHTS_ATTRIBUTE = "title_differentiation";

export const ITEM_HIGHLIGHTS_MAX = 125;
export const ITEM_NAME_MAX = 75;

function normalise(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Turns AI (or typed) text into valid Item Highlights: comma-separated short phrases, no phrase that is
 * already in the item name, no repeats, and no more than 125 characters in total (whole phrases only).
 * Returns null when nothing usable is left.
 */
export function fitItemHighlights(raw: string | null | undefined, itemName: string | null | undefined): string | null {
  if (!raw) return null;

  const name = normalise(itemName ?? "");
  const seen = new Set<string>();
  const kept: string[] = [];
  let length = 0;

  const phrases = raw
    .split(/[,;\n]+/)
    .map((phrase) => phrase.replace(/^\s*(?:[-*\u2022]|\d+[.)])\s+/, "").replace(/[.\s]+$/, "").trim())
    .filter(Boolean);

  for (const phrase of phrases) {
    const key = normalise(phrase);
    if (!key || seen.has(key)) continue;
    if (name && name.includes(key)) continue;

    const added = kept.length === 0 ? phrase.length : phrase.length + 2;
    if (length + added > ITEM_HIGHLIGHTS_MAX) continue;

    seen.add(key);
    kept.push(phrase);
    length += added;
  }

  return kept.length > 0 ? kept.join(", ") : null;
}

/** True when the current title is short enough for Amazon to accept Item Highlights alongside it. */
export function titleAllowsItemHighlights(title: string | null | undefined): boolean {
  const length = (title ?? "").trim().length;
  return length > 0 && length <= ITEM_NAME_MAX;
}

/**
 * Last check before Item Highlights are sent to Amazon. Returns a plain-English reason to stop, or null when
 * it is safe to send. Amazon rejects Item Highlights unless the live item name is 75 characters or fewer.
 */
export function itemHighlightsSendBlocker(highlights: string, liveItemName: string | null | undefined): string | null {
  const text = highlights.trim();
  if (!text) return "There are no Item Highlights to send.";
  if (text.length > ITEM_HIGHLIGHTS_MAX) return `Item Highlights are ${text.length} characters; Amazon allows up to ${ITEM_HIGHLIGHTS_MAX}.`;
  const name = (liveItemName ?? "").trim();
  if (!name) return "Could not read this listing's current title from Amazon, so Item Highlights were not sent.";
  if (name.length > ITEM_NAME_MAX) {
    return `The live title is ${name.length} characters. Amazon accepts Item Highlights only with a title of ${ITEM_NAME_MAX} or fewer, so send the shorter title first.`;
  }
  return null;
}

// Shortens text to at most `max` characters without cutting a word in half.
export function cutAtWordBoundary(text: string, max: number): string {
  if (text.length <= max) return text.trim();
  const slice = text.slice(0, max + 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(max / 2) ? slice.slice(0, lastSpace) : text.slice(0, max);
  return cut.replace(/[\s|,&-]+$/, "").trim();
}


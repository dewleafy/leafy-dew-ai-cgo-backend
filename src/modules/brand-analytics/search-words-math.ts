// Which words shoppers typed that a listing does not contain. Pure, so it can be tested.
const SKIP = new Set("a an and are as at by for from in into is it of on or the to with without your my set pack of ke ki ka liye li me mein par se aur batao lagane wala wali".split(" "));
const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
export const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !SKIP.has(w)).map(stem);

export type Query = { query: string; volume: number; seen: number; clicks: number; bought: number };

export function compareWords(listingText: string, queries: Query[]) {
  const have = new Set(words(listingText));
  const rows = [...queries]
    .sort((a, b) => b.bought - a.bought || b.clicks - a.clicks || b.volume - a.volume)
    .map((q) => ({ ...q, missing: [...new Set(words(q.query))].filter((w) => !have.has(w)) }));
  const total = new Map<string, { searches: number; clicks: number }>();
  for (const r of rows) for (const w of r.missing) {
    const t = total.get(w) ?? { searches: 0, clicks: 0 };
    total.set(w, { searches: t.searches + r.volume, clicks: t.clicks + r.clicks });
  }
  const missing = [...total].map(([word, t]) => ({ word, ...t })).sort((a, b) => b.clicks - a.clicks || b.searches - a.searches).slice(0, 20);
  return { queries: rows.slice(0, 25), missing };
}

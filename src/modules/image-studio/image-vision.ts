// What the AI vision step must answer for each picture, and how its reply is checked.
export const IMAGE_TYPES = ["MAIN", "LIFESTYLE", "INFOGRAPHIC", "CLOSE_UP", "SIZE_OR_SCALE", "PACK_OR_SET", "ANGLE", "OTHER"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export type ImageJudgement = {
  slot: number;
  type: ImageType;
  score: number; // 1 (weak) to 5 (strong)
  good: string;
  change: string;
  why: string;
};
export type ImageSetJudgement = { images: ImageJudgement[]; missing: string[]; summary: string };

export function buildImageAuditPrompt(productLabel: string, count: number): string {
  return [
    `You are reviewing the ${count} Amazon.in listing pictures (in order, slot 1 is the main image) for this product: ${productLabel}.`,
    "Judge each picture as a buyer scrolling on a phone would. Be specific and short. Never suggest changing the product itself (its shape, colour or details); only the background, framing, props, text and layout around it.",
    "Buyer reasons to tie advice to: trust and proof of quality; clear size and scale; seeing it in use at home; the look and feel it gives a room; clear benefits and what is included.",
    "Reply with JSON only, no other text, in this exact shape:",
    '{"images":[{"slot":1,"type":"MAIN|LIFESTYLE|INFOGRAPHIC|CLOSE_UP|SIZE_OR_SCALE|PACK_OR_SET|ANGLE|OTHER","score":1-5,"good":"one short sentence","change":"one specific change","why":"the buyer reason"}],"missing":["picture types a buyer would expect that are not in the set"],"summary":"two short sentences"}'
  ].join("\n");
}

export function parseImageAudit(text: string, count: number): ImageSetJudgement | null {
  try {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const raw = JSON.parse(text.slice(start, end + 1)) as { images?: unknown; missing?: unknown; summary?: unknown };
    if (!Array.isArray(raw.images)) return null;
    const images: ImageJudgement[] = [];
    for (const it of raw.images as Array<Record<string, unknown>>) {
      const slot = Number(it.slot);
      const type = String(it.type ?? "OTHER").toUpperCase() as ImageType;
      const score = Number(it.score);
      if (!Number.isInteger(slot) || slot < 1 || slot > count || !Number.isFinite(score)) continue;
      const s = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 400) : "");
      images.push({ slot, type: (IMAGE_TYPES as readonly string[]).includes(type) ? type : "OTHER", score: Math.min(5, Math.max(1, Math.round(score))), good: s(it.good), change: s(it.change), why: s(it.why) });
    }
    if (images.length === 0) return null;
    const missing = Array.isArray(raw.missing) ? (raw.missing as unknown[]).filter((m): m is string => typeof m === "string").map((m) => m.slice(0, 160)).slice(0, 8) : [];
    return { images, missing, summary: typeof raw.summary === "string" ? raw.summary.slice(0, 500) : "" };
  } catch {
    return null;
  }
}

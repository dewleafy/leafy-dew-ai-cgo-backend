import sharp from "sharp";

// Exact checks done by plain code on the picture's own numbers (pixels). No AI here.
// Judgement about meaning (lifestyle? infographic? attractive?) is done separately by AI vision.

export type ExactImageChecks = {
  width: number;
  height: number;
  minSide: number;
  isSquare: boolean;
  whiteBorderPct: number; // share of the outer edge that is (nearly) pure white
  productFillPct: number; // share of the frame covered by the non-white area's bounding box
  meanBrightness: number; // 0 (black) to 255 (white)
  sharpness: number; // strength of the sharpest 1% of edges; higher = crisper
  notes: string[];
};

export function analysePixels(gray: Uint8Array, rgbMinChannel: Uint8Array, width: number, height: number): Omit<ExactImageChecks, "width" | "height" | "minSide" | "isSquare" | "notes"> {
  const WHITE = 245;
  const at = (x: number, y: number) => y * width + x;
  let borderTotal = 0, borderWhite = 0;
  const edge = Math.max(1, Math.floor(Math.min(width, height) * 0.02));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < edge || y < edge || x >= width - edge || y >= height - edge) {
        borderTotal += 1;
        if (rgbMinChannel[at(x, y)] >= WHITE) borderWhite += 1;
      }
    }
  }
  // bounding box of everything that is not near-white
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgbMinChannel[at(x, y)] < WHITE - 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const fill = maxX < 0 ? 0 : ((maxX - minX + 1) * (maxY - minY + 1)) / (width * height);
  let sum = 0;
  const hist = new Uint32Array(256);
  let pairs = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = gray[at(x, y)];
      sum += v;
      if (x + 1 < width) { hist[Math.abs(v - gray[at(x + 1, y)])] += 1; pairs += 1; }
      if (y + 1 < height) { hist[Math.abs(v - gray[at(x, y + 1)])] += 1; pairs += 1; }
    }
  }
  // mean of the strongest 1% of neighbour differences: a flat white background cannot drag it down
  let want = Math.max(1, Math.floor(pairs * 0.01)), taken = 0, acc = 0;
  for (let d = 255; d >= 0 && want > 0; d--) {
    const use = Math.min(hist[d], want);
    acc += use * d; taken += use; want -= use;
  }
  const sharp = taken ? acc / taken : 0;
  return {
    whiteBorderPct: borderTotal ? Math.round((1000 * borderWhite) / borderTotal) / 10 : 0,
    productFillPct: Math.round(fill * 1000) / 10,
    meanBrightness: Math.round(sum / (width * height)),
    sharpness: Math.round(sharp * 10) / 10
  };
}

export function exactNotes(c: Omit<ExactImageChecks, "notes">, isMain: boolean): string[] {
  const n: string[] = [];
  if (c.minSide < 1000) n.push(`Served at ${c.width}x${c.height}. Amazon's zoom needs at least 1000 pixels on the longer side; this may be a smaller copy of your upload, so check the original.`);
  if (isMain) {
    if (c.whiteBorderPct < 95) n.push(`Main image: only ${c.whiteBorderPct}% of the edge is pure white. Amazon expects a pure white background.`);
    if (c.productFillPct < 70) n.push(`Main image: the product fills about ${c.productFillPct}% of the frame. Amazon suggests about 85%.`);
  }
  if (c.meanBrightness < 90) n.push("The picture is dark.");
  if (c.sharpness < 20) n.push("The picture may look soft or blurry.");
  return n;
}

export async function analyseImageBuffer(buf: Buffer, isMain: boolean): Promise<ExactImageChecks> {
  const base = sharp(buf).rotate();
  const meta = await base.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const small = base.clone().resize({ width: 400, height: 400, fit: "inside", withoutEnlargement: true }).removeAlpha();
  const { data, info } = await small.raw().toBuffer({ resolveWithObject: true });
  const px = info.width * info.height;
  const gray = new Uint8Array(px);
  const minCh = new Uint8Array(px);
  for (let i = 0; i < px; i++) {
    const r = data[i * info.channels], g = data[i * info.channels + 1], b = data[i * info.channels + 2];
    gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    minCh[i] = Math.min(r, g, b);
  }
  const core = analysePixels(gray, minCh, info.width, info.height);
  const full = { width, height, minSide: Math.min(width, height), isSquare: Math.abs(width - height) <= Math.max(width, height) * 0.02, ...core };
  return { ...full, notes: exactNotes(full, isMain) };
}

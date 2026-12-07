import sharp from "sharp";
import { supabase } from "../../db/supabase";
import { fetchImage } from "./image-studio.service";

// Sample main picture: the real product pixels, cut to the product's edges, centred on a pure white square.
// Nothing is drawn or invented. The only change to the product is its size (resampled to fill ~85% of the frame).
export const CANVAS = 2000;
export const FILL = 0.85;
const NOT_WHITE = 233;

export type MainSample = { jpeg: Buffer; productW: number; productH: number; scale: number; notes: string[] };

export async function composeWhiteMain(source: Buffer): Promise<MainSample | null> {
  const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (Math.min(data[i], data[i + 1], data[i + 2]) < NOT_WHITE) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const pw = maxX - minX + 1, ph = maxY - minY + 1;
  if (pw < 50 || ph < 50) return null;
  const target = Math.round(CANVAS * FILL);
  const scale = Math.min(target / pw, target / ph);
  const outW = Math.max(1, Math.round(pw * scale)), outH = Math.max(1, Math.round(ph * scale));
  const piece = await sharp(source).removeAlpha().extract({ left: minX, top: minY, width: pw, height: ph }).resize(outW, outH, { kernel: "lanczos3" }).toBuffer();
  const jpeg = await sharp({ create: { width: CANVAS, height: CANVAS, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([{ input: piece, left: Math.round((CANVAS - outW) / 2), top: Math.round((CANVAS - outH) / 2) }])
    .jpeg({ quality: 92 }).toBuffer();
  const notes: string[] = [];
  if (scale > 1.5) notes.push("The source photo is small, so the product was enlarged a lot and may look a little soft. A bigger photo on white would look better.");
  return { jpeg, productW: pw, productH: ph, scale: Math.round(scale * 100) / 100, notes };
}

export type SampleRow = { id: string; sku: string; kind: string; source_slot: number | null; status: string; note: string | null; data_url?: string; created_at: string };

export async function createWhiteMainSample(sellerId: string, sku: string, wantedSlot?: number): Promise<{ sample: SampleRow | null; message: string }> {
  const { data: rows } = await supabase.from("image_audits").select("image_slot, image_url, exact").eq("seller_id", sellerId).eq("sku", sku).order("image_slot", { ascending: true });
  type R = { image_slot: number; image_url: string; exact: { whiteBorderPct?: number; minSide?: number } };
  const list = (rows ?? []) as R[];
  if (list.length === 0) return { sample: null, message: "Press “Check images” for this product first." };
  const whites = list.filter((r) => (r.exact?.whiteBorderPct ?? 0) >= 90);
  const pick = wantedSlot ? list.find((r) => r.image_slot === wantedSlot) : whites.sort((a, b) => (b.exact?.minSide ?? 0) - (a.exact?.minSide ?? 0))[0];
  if (!pick) return { sample: null, message: "None of your pictures is a product on a plain white background, so I cannot make a clean main picture without inventing pixels. Add one product photo on white and check again." };
  const buf = await fetchImage(pick.image_url);
  if (!buf) return { sample: null, message: "Could not load that picture right now." };
  const out = await composeWhiteMain(buf);
  if (!out) return { sample: null, message: "Could not find the product in that picture." };
  const dataUrl = `data:image/jpeg;base64,${out.jpeg.toString("base64")}`;
  const note = [`Made from your picture ${pick.image_slot}: product cut to its edges and centred on pure white, filling about ${Math.round(FILL * 100)}% of the frame.`, ...out.notes].join(" ");
  const { data, error } = await supabase.from("image_samples").insert({ seller_id: sellerId, sku, kind: "MAIN_WHITE", source_slot: pick.image_slot, status: "PENDING", note, data_url: dataUrl })
    .select("id, sku, kind, source_slot, status, note, created_at").single<SampleRow>();
  if (error || !data) return { sample: null, message: "Could not save the sample." };
  return { sample: { ...data, data_url: dataUrl }, message: "" };
}

export async function listSamples(sellerId: string, sku: string): Promise<SampleRow[]> {
  const { data } = await supabase.from("image_samples").select("id, sku, kind, source_slot, status, note, data_url, created_at").eq("seller_id", sellerId).eq("sku", sku).order("created_at", { ascending: false }).limit(6);
  return (data ?? []) as SampleRow[];
}

export async function decideSample(sellerId: string, id: string, decision: "APPROVED" | "REJECTED"): Promise<boolean> {
  const { data, error } = await supabase.from("image_samples").update({ status: decision, decided_at: new Date().toISOString() }).eq("seller_id", sellerId).eq("id", id).select("id");
  return !error && (data ?? []).length > 0;
}

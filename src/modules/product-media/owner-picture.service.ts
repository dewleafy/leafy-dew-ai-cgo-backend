// Owner uploads their own product pictures (main + up to 5 extra) and they are checked against
// Amazon's basic picture rules before being saved. Saving a picture here does NOT send it to
// Amazon. Sending is a separate, gated step (listing-image.service.ts -> sendExtraImages / sendMainImage).
import sharp from "sharp";
import { supabase } from "../../db/supabase";
import { cleanText } from "../amazon-sp/amazon-sp-utils";
import { saveManualProductMedia } from "./product-media.service";

const BUCKET = "social-media";
export const OWNER_PICTURE_MAX_BYTES = 5 * 1024 * 1024;
export const OWNER_PICTURE_MIN_SIDE_PX = 1000;
export const OWNER_PICTURE_MAX_EXTRA_SLOTS = 5;
// Amazon asks for a pure white background on the main picture. Checked on the outer border of the image.
const MAIN_BACKGROUND_WHITE_THRESHOLD = 240;
const MAIN_BACKGROUND_MIN_WHITE_SHARE = 0.9;

export type OwnerPictureSlot = "main" | "extra";

export type OwnerPictureCheck = {
  ok: boolean;
  problems: string[];
  width: number;
  height: number;
  whiteBackgroundShare: number | null;
};

export function parseImageDataUrl(dataUrl: string): { mime: "image/jpeg" | "image/png"; buffer: Buffer } {
  const match = /^data:(image\/jpeg|image\/png);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) throw new Error("Please upload a JPG or PNG picture.");
  const buffer = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (buffer.length === 0) throw new Error("The picture is empty.");
  if (buffer.length > OWNER_PICTURE_MAX_BYTES) throw new Error("The picture is larger than 5 MB. Please make it smaller.");
  return { mime: match[1] as "image/jpeg" | "image/png", buffer };
}

export async function checkOwnerPicture(buffer: Buffer, slot: OwnerPictureSlot): Promise<OwnerPictureCheck> {
  const problems: string[] = [];
  const meta = await sharp(buffer).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;

  if (!width || !height) problems.push("The picture could not be read. Please try a different file.");
  if (Math.max(width, height) < OWNER_PICTURE_MIN_SIDE_PX) {
    problems.push(`The longest side is ${Math.max(width, height)} px. Amazon needs at least ${OWNER_PICTURE_MIN_SIDE_PX} px so customers can zoom.`);
  }

  let whiteBackgroundShare: number | null = null;
  if (slot === "main" && width && height) {
    const small = await sharp(buffer).resize(200, 200, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const { data, info } = small;
    let border = 0;
    let white = 0;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const onBorder = x < 3 || y < 3 || x >= info.width - 3 || y >= info.height - 3;
        if (!onBorder) continue;
        const i = (y * info.width + x) * info.channels;
        border++;
        if (data[i] >= MAIN_BACKGROUND_WHITE_THRESHOLD && data[i + 1] >= MAIN_BACKGROUND_WHITE_THRESHOLD && data[i + 2] >= MAIN_BACKGROUND_WHITE_THRESHOLD) white++;
      }
    }
    whiteBackgroundShare = border ? Math.round((white / border) * 1000) / 1000 : 0;
    if (whiteBackgroundShare < MAIN_BACKGROUND_MIN_WHITE_SHARE) {
      problems.push("The main picture needs a pure white background. Please upload a picture with a plain white background.");
    }
  }

  return { ok: problems.length === 0, problems, width, height, whiteBackgroundShare };
}

export async function saveOwnerPicture(input: {
  sellerId: string;
  sku: string;
  asin?: string | null;
  productName?: string | null;
  dataUrl: string;
}) {
  const sellerId = cleanText(input.sellerId) ?? "default";
  const sku = cleanText(input.sku);
  if (!sku) throw new Error("A SKU is required.");

  const { buffer } = parseImageDataUrl(input.dataUrl);
  const check = await checkOwnerPicture(buffer, "main");
  if (!check.ok) {
    return { ok: false as const, check };
  }

  // Re-encode as JPEG, honour the phone's rotation, and drop metadata (location etc.).
  const jpeg = await sharp(buffer).rotate().jpeg({ quality: 90 }).toBuffer();
  const file = `product-media/${sellerId}/${sku}/main-${Date.now()}.jpg`;
  const upload = await supabase.storage.from(BUCKET).upload(file, jpeg, { contentType: "image/jpeg", upsert: false });
  if (upload.error) throw new Error("Could not store the picture.");
  const url = supabase.storage.from(BUCKET).getPublicUrl(file).data.publicUrl;

  const { data: existing, error: readError } = await supabase
    .from("product_media")
    .select("main_image_url, image_urls, asin, product_name")
    .eq("seller_id", sellerId)
    .eq("sku", sku)
    .maybeSingle<{ main_image_url: string | null; image_urls: string[] | null; asin: string | null; product_name: string | null }>();
  if (readError) throw new Error("Could not read the product's pictures.");

  const currentMain = existing?.main_image_url ?? null;
  const currentExtras = (existing?.image_urls ?? []).filter((u) => u && u !== currentMain).slice(0, OWNER_PICTURE_MAX_EXTRA_SLOTS);

  // Only the main picture comes through here. Extra pictures use replaceExtraPicture below.
  const saved = await saveManualProductMedia({
    sellerId,
    sku,
    asin: cleanText(input.asin) ?? existing?.asin ?? null,
    productName: cleanText(input.productName) ?? existing?.product_name ?? null,
    mainImageUrl: url,
    imageUrls: currentExtras
  });

  return { ok: true as const, check, url, row: saved.row };
}

// Replace the extra picture at a given position (1 to 5) for a product.
export async function replaceExtraPicture(input: { sellerId: string; sku: string; position: number; dataUrl: string }) {
  if (!Number.isInteger(input.position) || input.position < 1 || input.position > OWNER_PICTURE_MAX_EXTRA_SLOTS) {
    throw new Error("The extra picture position must be 1 to 5.");
  }
  const sellerId = cleanText(input.sellerId) ?? "default";
  const sku = cleanText(input.sku);
  if (!sku) throw new Error("A SKU is required.");

  const { buffer } = parseImageDataUrl(input.dataUrl);
  const check = await checkOwnerPicture(buffer, "extra");
  if (!check.ok) return { ok: false as const, check };

  const jpeg = await sharp(buffer).rotate().jpeg({ quality: 90 }).toBuffer();
  const file = `product-media/${sellerId}/${sku}/extra${input.position}-${Date.now()}.jpg`;
  const upload = await supabase.storage.from(BUCKET).upload(file, jpeg, { contentType: "image/jpeg", upsert: false });
  if (upload.error) throw new Error("Could not store the picture.");
  const url = supabase.storage.from(BUCKET).getPublicUrl(file).data.publicUrl;

  const { data: existing, error: readError } = await supabase
    .from("product_media")
    .select("main_image_url, image_urls, asin, product_name")
    .eq("seller_id", sellerId)
    .eq("sku", sku)
    .maybeSingle<{ main_image_url: string | null; image_urls: string[] | null; asin: string | null; product_name: string | null }>();
  if (readError) throw new Error("Could not read the product's pictures.");
  if (!existing?.main_image_url) throw new Error("Please upload the main picture first.");

  const extras = (existing.image_urls ?? []).filter((u) => u && u !== existing.main_image_url).slice(0, OWNER_PICTURE_MAX_EXTRA_SLOTS);
  while (extras.length < input.position) extras.push("");
  extras[input.position - 1] = url;
  const cleanExtras = extras.filter(Boolean);

  const saved = await saveManualProductMedia({
    sellerId,
    sku,
    asin: existing.asin,
    productName: existing.product_name,
    mainImageUrl: existing.main_image_url,
    imageUrls: cleanExtras
  });
  return { ok: true as const, check, url, row: saved.row };
}

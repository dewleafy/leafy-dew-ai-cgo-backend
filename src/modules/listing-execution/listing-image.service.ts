// Sends a main picture the owner approved to Amazon, through the official Listings Items API.
import { env } from "../../config/env";
import { supabase } from "../../db/supabase";
import { requireConnectedConnection } from "../amazon-sp/amazon-sp.service";
import { amazonSpGet, amazonSpPatch } from "../amazon-sp/amazon-sp-client.service";
import { getAmazonSpAccessToken } from "../amazon-sp/amazon-sp-token.service";
import { cleanText } from "../amazon-sp/amazon-sp-utils";
import { getSafetyControlSettings } from "../safety-control/safety-control.service";
import { acceptedOrThrow } from "./amazon-answer";

const BUCKET = "social-media";

export async function sendMainImage(sellerId: string, sku: string, sampleId: string): Promise<string> {
  if (!(await getSafetyControlSettings(sellerId))?.imageLiveExecutionEnabled) throw new Error("Picture changes are switched off.");
  const { data: sample, error } = await supabase.from("image_samples").select("data_url, status").eq("seller_id", sellerId).eq("id", sampleId).maybeSingle<{ data_url: string; status: string }>();
  if (error || !sample || sample.status !== "APPROVED") throw new Error("This picture is not approved.");
  const base64 = sample.data_url.split(",")[1];
  if (!base64) throw new Error("The approved picture could not be read.");

  const connection = await requireConnectedConnection(sellerId);
  const accessToken = await getAmazonSpAccessToken(connection.id);
  const amazonSellerId = cleanText(connection.amazon_seller_id) ?? cleanText(env.SP_API_AMAZON_SELLER_ID);
  if (!amazonSellerId) throw new Error("The Amazon seller account is not confirmed yet.");
  const path = `/listings/2021-08-01/items/${encodeURIComponent(amazonSellerId)}/${encodeURIComponent(sku)}`;

  const current = await amazonSpGet<{ summaries?: Array<{ productType?: string; mainImage?: { link?: string } }> }>({
    path, query: { marketplaceIds: [connection.marketplace_id], includedData: ["summaries"] }, accessToken, region: connection.region, stage: "GET_LISTINGS_ITEM_FOR_IMAGE"
  });
  const summary = current.summaries?.[0];
  if (!summary?.productType) throw new Error("Amazon did not give this product's type.");

  const file = `amazon/${sampleId}.jpg`;
  const upload = await supabase.storage.from(BUCKET).upload(file, Buffer.from(base64, "base64"), { contentType: "image/jpeg", upsert: true });
  if (upload.error) throw new Error("Could not store the picture.");
  const url = supabase.storage.from(BUCKET).getPublicUrl(file).data.publicUrl;

  const body = { productType: summary.productType, patches: [{ op: "replace", path: "/attributes/main_product_image_locator", value: [{ media_location: url, marketplace_id: connection.marketplace_id }] }] };
  const send = async (mode?: string) => acceptedOrThrow(await amazonSpPatch<unknown>({
    path, query: { marketplaceIds: [connection.marketplace_id], ...(mode ? { mode } : {}) }, body, accessToken, region: connection.region, stage: mode ? "PATCH_IMAGE_PREVIEW" : "PATCH_IMAGE"
  }));
  await send("VALIDATION_PREVIEW");
  // The old picture's address is recorded before the change, so it can be put back.
  const saved = await supabase.from("safety_audit_events").insert({
    seller_id: sellerId, event_type: "MAIN_IMAGE_CHANGE", actor: "founder", before_state: { sku, mainImage: summary.mainImage?.link ?? null }, after_state: { sku, mainImage: url }, note: `Main picture for ${sku}`, metadata: {}
  });
  if (saved.error) throw new Error("Could not record the old picture, so nothing was sent.");
  await send();
  return `Main picture for ${sku} sent to Amazon. Old picture: ${summary.mainImage?.link ?? "none"}`;
}

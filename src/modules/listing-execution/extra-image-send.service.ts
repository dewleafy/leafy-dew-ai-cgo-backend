// Sends a product's owner-uploaded extra pictures (1 to 5) to Amazon through the official Listings Items API.
// Gated by the same switch as the main picture (imageLiveExecutionEnabled). Off by default.
import { env } from "../../config/env";
import { supabase } from "../../db/supabase";
import { requireConnectedConnection } from "../amazon-sp/amazon-sp.service";
import { amazonSpGet, amazonSpPatch } from "../amazon-sp/amazon-sp-client.service";
import { getAmazonSpAccessToken } from "../amazon-sp/amazon-sp-token.service";
import { cleanText } from "../amazon-sp/amazon-sp-utils";
import { getSafetyControlSettings } from "../safety-control/safety-control.service";
import { acceptedOrThrow } from "./amazon-answer";

const MAX_EXTRA = 5;

export async function sendExtraImages(sellerId: string, sku: string): Promise<string> {
  if (!(await getSafetyControlSettings(sellerId))?.imageLiveExecutionEnabled) throw new Error("Picture changes are switched off.");

  const { data: media, error } = await supabase
    .from("product_media")
    .select("main_image_url, image_urls")
    .eq("seller_id", sellerId)
    .eq("sku", sku)
    .maybeSingle<{ main_image_url: string | null; image_urls: string[] | null }>();
  if (error) throw new Error("Could not read the product's pictures.");
  const extras = (media?.image_urls ?? []).filter((u) => u && u !== media?.main_image_url).slice(0, MAX_EXTRA);
  if (extras.length === 0) throw new Error("There are no extra pictures to send for this product.");

  const connection = await requireConnectedConnection(sellerId);
  const accessToken = await getAmazonSpAccessToken(connection.id);
  const amazonSellerId = cleanText(connection.amazon_seller_id) ?? cleanText(env.SP_API_AMAZON_SELLER_ID);
  if (!amazonSellerId) throw new Error("The Amazon seller account is not confirmed yet.");
  const path = `/listings/2021-08-01/items/${encodeURIComponent(amazonSellerId)}/${encodeURIComponent(sku)}`;

  const current = await amazonSpGet<{ summaries?: Array<{ productType?: string }>; attributes?: Record<string, Array<{ media_location?: string }>> }>({
    path,
    query: { marketplaceIds: [connection.marketplace_id], includedData: ["summaries", "attributes"] },
    accessToken,
    region: connection.region,
    stage: "GET_LISTINGS_ITEM_FOR_EXTRA_IMAGES"
  });
  const productType = current.summaries?.[0]?.productType;
  if (!productType) throw new Error("Amazon did not give this product's type.");

  const patches = extras.map((url, i) => ({
    op: "replace",
    path: `/attributes/other_product_image_locator_${i + 1}`,
    value: [{ media_location: url, marketplace_id: connection.marketplace_id }]
  }));
  const body = { productType, patches };

  const send = async (mode?: string) => acceptedOrThrow(await amazonSpPatch<unknown>({
    path,
    query: { marketplaceIds: [connection.marketplace_id], ...(mode ? { mode } : {}) },
    body,
    accessToken,
    region: connection.region,
    stage: mode ? "PATCH_EXTRA_IMAGES_PREVIEW" : "PATCH_EXTRA_IMAGES"
  }));

  // Amazon checks the change first; nothing is sent for real if that check fails.
  await send("VALIDATION_PREVIEW");

  // Record what the listing had before, so it can be put back.
  const before = {
    sku,
    extraImages: [1, 2, 3, 4, 5].map((n) => current.attributes?.[`other_product_image_locator_${n}`]?.[0]?.media_location ?? null)
  };
  const saved = await supabase.from("safety_audit_events").insert({
    seller_id: sellerId,
    event_type: "EXTRA_IMAGE_CHANGE",
    actor: "founder",
    before_state: before,
    after_state: { sku, extraImages: extras },
    note: `Extra pictures for ${sku} (${extras.length})`,
    metadata: {}
  });
  if (saved.error) throw new Error("Could not record the old pictures, so nothing was sent.");

  await send();
  return `${extras.length} extra picture(s) sent to Amazon for ${sku}.`;
}

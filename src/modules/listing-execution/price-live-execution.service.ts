// Sends an APPROVED price change for ONE product to Amazon through the Listings Items API, and can put the old price back.
// Off unless ALL of these are true:
//   1. env PRICE_LIVE_ENABLED is "on"
//   2. the SKU is listed in env PRICE_LIVE_SKU_ALLOWLIST (comma-separated; empty by default)
//   3. the approval row is APPROVED by the owner
// Amazon checks the change first (VALIDATION_PREVIEW); the real change only goes out after that passes.
import { env } from "../../config/env";
import { supabase } from "../../db/supabase";
import { requireConnectedConnection } from "../amazon-sp/amazon-sp.service";
import { amazonSpGet, amazonSpPatch } from "../amazon-sp/amazon-sp-client.service";
import { getAmazonSpAccessToken } from "../amazon-sp/amazon-sp-token.service";
import { cleanText } from "../amazon-sp/amazon-sp-utils";
import { acceptedOrThrow } from "./amazon-answer";

export function priceLiveAllowedSkus(): string[] {
  const raw = process.env.PRICE_LIVE_SKU_ALLOWLIST ?? "";
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

export function assertPriceLiveAllowed(sku: string, approvalStatus: string): void {
  if (process.env.PRICE_LIVE_ENABLED !== "on") throw new Error("Price changes are switched off.");
  if (!priceLiveAllowedSkus().includes(sku)) throw new Error("This product is not on the price-change allowlist.");
  if (approvalStatus !== "APPROVED") throw new Error("This price change is not approved yet.");
}

export async function sendPriceChange(input: {
  sellerId: string;
  sku: string;
  newPrice: number;
  approvalStatus: string;
  action: "CHANGE" | "UNDO";
}): Promise<string> {
  assertPriceLiveAllowed(input.sku, input.approvalStatus);
  if (!(input.newPrice > 0)) throw new Error("The new price must be more than zero.");

  const connection = await requireConnectedConnection(input.sellerId);
  const accessToken = await getAmazonSpAccessToken(connection.id);
  const amazonSellerId = cleanText(connection.amazon_seller_id) ?? cleanText(env.SP_API_AMAZON_SELLER_ID);
  if (!amazonSellerId) throw new Error("The Amazon seller account is not confirmed yet.");
  const path = `/listings/2021-08-01/items/${encodeURIComponent(amazonSellerId)}/${encodeURIComponent(input.sku)}`;

  const current = await amazonSpGet<{ summaries?: Array<{ productType?: string }>; attributes?: Record<string, Array<{ our_price?: Array<{ schedule?: Array<{ value_with_tax?: number }> }> }>> }>({
    path,
    query: { marketplaceIds: [connection.marketplace_id], includedData: ["summaries", "attributes"] },
    accessToken,
    region: connection.region,
    stage: "GET_LISTINGS_ITEM_FOR_PRICE"
  });
  const productType = current.summaries?.[0]?.productType;
  if (!productType) throw new Error("Amazon did not give this product's type.");
  const oldPrice = current.attributes?.purchasable_offer?.[0]?.our_price?.[0]?.schedule?.[0]?.value_with_tax ?? null;

  const body = {
    productType,
    patches: [{
      op: "replace",
      path: "/attributes/purchasable_offer",
      value: [{
        marketplace_id: connection.marketplace_id,
        currency: "INR",
        audience: "ALL",
        our_price: [{ schedule: [{ value_with_tax: input.newPrice }] }]
      }]
    }]
  };

  const send = async (mode?: string) => acceptedOrThrow(await amazonSpPatch<unknown>({
    path,
    query: { marketplaceIds: [connection.marketplace_id], ...(mode ? { mode } : {}) },
    body,
    accessToken,
    region: connection.region,
    stage: mode ? "PATCH_PRICE_PREVIEW" : "PATCH_PRICE"
  }));

  await send("VALIDATION_PREVIEW");

  // Record the old price first, so the change can be put back.
  const saved = await supabase.from("safety_audit_events").insert({
    seller_id: input.sellerId,
    event_type: input.action === "UNDO" ? "PRICE_UNDO" : "PRICE_CHANGE",
    actor: "founder",
    before_state: { sku: input.sku, price: oldPrice },
    after_state: { sku: input.sku, price: input.newPrice },
    note: `${input.action === "UNDO" ? "Price put back" : "Price changed"} for ${input.sku}`,
    metadata: {}
  });
  if (saved.error) throw new Error("Could not record the old price, so nothing was sent.");

  await send();
  return `Price for ${input.sku} set to ₹${input.newPrice}. Old price: ${oldPrice ?? "unknown"}.`;
}

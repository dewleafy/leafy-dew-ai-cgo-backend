// What a fresh Amazon listing changes on an existing product passport. Only real differences are
// returned, so an unchanged product is not written to the database at all.
export type PassportSnapshot = {
  id: string;
  sku: string | null;
  asin: string | null;
  product_name: string | null;
  product_type: string | null;
  category: string | null;
  selling_price: number | string | null;
  status: string | null;
  brand: string | null;
};

export type ListingFacts = {
  sku: string | null;
  asin: string | null;
  productName: string | null;
  productType: string | null;
  price: number | null;
};

export function passportListingChanges(
  existing: PassportSnapshot,
  listing: ListingFacts,
  brand: { name: string; isSecondary: boolean },
  status: string
): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  if (!existing.sku && listing.sku) changes.sku = listing.sku;
  // ASIN follows Amazon's current report: a relist can move a SKU to a new ASIN.
  if (listing.asin && existing.asin !== listing.asin) changes.asin = listing.asin;
  if (listing.productName && existing.product_name !== listing.productName) changes.product_name = listing.productName;
  if (listing.productType) {
    if (existing.product_type !== listing.productType) changes.product_type = listing.productType;
    if (existing.category !== listing.productType) changes.category = listing.productType;
  }
  if (listing.price !== null && listing.price !== undefined) {
    const current = existing.selling_price === null ? null : Number(existing.selling_price);
    if (current !== Number(listing.price)) changes.selling_price = listing.price;
  }
  if (existing.status !== status) changes.status = status;
  // Fill a blank brand, or correct towards a brand we can detect. Never overwrite a hand-typed one.
  if (existing.brand !== brand.name && (!existing.brand || brand.isSecondary)) changes.brand = brand.name;
  return changes;
}

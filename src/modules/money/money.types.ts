export type MoneyBrandFilter = "BOTH" | "LEAFY_DEW" | "ZIRO_KART";

export type MoneyProductRow = {
  sku: string;
  productName: string | null;
  brand: "Leafy Dew" | "Ziro Kart";
  orders: number;
  unitsSold: number;
  unitsReturned: number;
  // All money below is in rupees, before GST on the sale (GST collected from buyers is not income).
  revenue: number; // product price received, after promo discounts, minus refunded price
  amazonFees: number; // closing fee, refund commission, Easy Ship charge, postage and GST on these fees (a cost)
  productAndPackagingCost: number | null; // null when no cost has been entered for this product
  profitBeforeAds: number | null;
  adSpend: number | null; // ad spend Amazon Ads attributes to this product in the window (null when none recorded)
  profitPerUnit: number | null;
  marginPercent: number | null;
  status: "PROFIT" | "LOSS" | "NEEDS_COST_DATA";
};

export type MoneyRupeeSplit = {
  // How each Rs 100 of net revenue was used. Only filled when every sold product has a cost.
  productCost: number;
  packagingCost: number;
  amazonFees: number;
  shipping: number;
  returnsAndOther: number;
  profitBeforeAds: number;
  adSpend: number;
  profitAfterAds: number;
};

export type MoneyTotals = {
  orders: number;
  unitsSold: number;
  unitsReturned: number;
  revenue: number;
  amazonFees: number;
  productAndPackagingCost: number;
  profitBeforeAds: number;
  adSpend: number;
  profitAfterAds: number;
  // What Amazon really moved in the account in this window (includes GST collected, TCS, ad invoices).
  cashMovement: number;
  productsNeedingCost: number;
  revenueWithoutCost: number;
};

export type MoneySummaryResponse = {
  window: { startDate: string; endDate: string };
  availableData: { earliest: string | null; latest: string | null; isStale: boolean };
  brand: MoneyBrandFilter;
  adSpendSource: "ADS_REPORTS" | "SETTLEMENT";
  totals: MoneyTotals;
  // Charges Amazon made that belong to no product (for example order cancellation charges). Positive = a cost. Only filled in the Both view.
  accountLevel: { total: number; items: Array<{ label: string; amount: number }> };
  perRs100: MoneyRupeeSplit | null;
  products: MoneyProductRow[];
  caveats: string[];
};

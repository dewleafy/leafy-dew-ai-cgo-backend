import axios from "axios";
import zlib from "zlib";
import { supabase } from "../../db/supabase";
import { retry } from "../../utils/retry";
import { logAmazonAdsApiCall, logSafeAmazonAdsSupabaseError } from "./amazon-ads-client.service";
import {
  AmazonAdsDashboardSummary,
  AmazonAdsSearchTermSummary,
  AmazonAdsSearchTermSummaryRow,
  AmazonAdsConnection,
  AmazonAdsRegion,
  AmazonAdsReportJob,
  SafeAmazonAdsAdvertisedProductDailyMetric,
  SafeAmazonAdsCampaignDailyMetric,
  SafeAmazonAdsSearchTermDailyMetric
} from "./amazon-ads.types";

const AMAZON_ADS_API_ENDPOINTS: Record<AmazonAdsRegion, string> = {
  NA: "https://advertising-api.amazon.com",
  EU: "https://advertising-api-eu.amazon.com",
  FE: "https://advertising-api-fe.amazon.com"
};

type CreateReportResponse = {
  reportId?: string;
  report_id?: string;
  status?: string;
};

type ReportStatusResponse = {
  reportId?: string;
  report_id?: string;
  status?: string;
  url?: string;
  location?: string;
  failureReason?: string;
  failure_reason?: string;
};

type RawCampaignMetricRow = {
  date?: string;
  campaignId?: string | number;
  campaignName?: string;
  impressions?: string | number;
  clicks?: string | number;
  cost?: string | number;
  purchases14d?: string | number;
  sales14d?: string | number;
};

type RawSearchTermMetricRow = RawCampaignMetricRow & {
  adGroupId?: string | number;
  adGroupName?: string;
  keywordId?: string | number;
  keyword?: string;
  matchType?: string;
  targeting?: string;
  searchTerm?: string;
};

type RawAdvertisedProductMetricRow = RawCampaignMetricRow & {
  adGroupId?: string | number;
  adGroupName?: string;
  adId?: string | number;
  advertisedAsin?: string;
  advertisedSku?: string;
};

type CampaignMetricRow = {
  campaign_id: string;
  campaign_name: string | null;
  report_date: string;
  impressions: number;
  clicks: number;
  cost: number;
  sales: number;
  orders: number;
  acos: number | null;
  roas: number | null;
  cpc: number | null;
  ctr: number | null;
  conversion_rate: number | null;
  last_synced_at: string | null;
};

type SearchTermMetricRow = CampaignMetricRow & {
  ad_group_id: string;
  ad_group_name: string | null;
  keyword_id: string | null;
  keyword: string | null;
  match_type: string | null;
  targeting: string | null;
  search_term: string;
};

type AdvertisedProductMetricRow = CampaignMetricRow & {
  ad_group_id: string;
  ad_group_name: string | null;
  ad_id: string | null;
  advertised_asin: string;
  advertised_sku: string | null;
};

type SearchTermSummaryMetricRow = {
  campaign_id: string;
  campaign_name: string | null;
  ad_group_id: string;
  ad_group_name: string | null;
  search_term: string;
  impressions: number | string | null;
  clicks: number | string | null;
  cost: number | string | null;
  sales: number | string | null;
  orders: number | string | null;
};

type DashboardMetricRow = {
  campaign_id: string;
  campaign_name: string | null;
  report_date: string;
  impressions: number | string | null;
  clicks: number | string | null;
  cost: number | string | null;
  sales: number | string | null;
  orders: number | string | null;
};

type MetricAccumulator = {
  impressions: number;
  clicks: number;
  cost: number;
  sales: number;
  orders: number;
};

type AggregatableMetricRow = {
  impressions: number | string | null;
  clicks: number | string | null;
  cost: number | string | null;
  sales: number | string | null;
  orders: number | string | null;
};

const ACTIVE_REPORT_STATUSES = ["REQUESTED", "PENDING", "PROCESSING", "IN_PROGRESS", "COMPLETED"];
const FINISHED_REPORT_STATUSES = ["DOWNLOADED", "SYNCED", "FAILED", "FAILURE", "CANCELLED", "CANCELED"];

function toNumber(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function safeDivide(numerator: number, denominator: number, multiplier = 1): number | null {
  if (denominator <= 0) {
    return null;
  }

  return (numerator / denominator) * multiplier;
}

function parseGzipJsonRows(buffer: Buffer): RawCampaignMetricRow[] {
  const decompressed = zlib.gunzipSync(buffer).toString("utf8").trim();

  if (!decompressed) {
    return [];
  }

  try {
    const parsed = JSON.parse(decompressed) as unknown;

    if (Array.isArray(parsed)) {
      return parsed.filter((row): row is RawCampaignMetricRow => Boolean(row) && typeof row === "object");
    }

    if (parsed && typeof parsed === "object") {
      const rows = (parsed as Record<string, unknown>).rows ?? (parsed as Record<string, unknown>).data;
      if (Array.isArray(rows)) {
        return rows.filter((row): row is RawCampaignMetricRow => Boolean(row) && typeof row === "object");
      }
    }
  } catch {
    return decompressed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => { try { return JSON.parse(line) as RawCampaignMetricRow; } catch { return null; } })
      .filter((r): r is RawCampaignMetricRow => r !== null);
  }

  return [];
}

function parseGzipJsonSearchTermRows(buffer: Buffer): RawSearchTermMetricRow[] {
  return parseGzipJsonRows(buffer) as RawSearchTermMetricRow[];
}

function parseGzipJsonAdvertisedProductRows(buffer: Buffer): RawAdvertisedProductMetricRow[] {
  return parseGzipJsonRows(buffer) as RawAdvertisedProductMetricRow[];
}

function toMetricInsertRow(input: {
  row: RawCampaignMetricRow;
  connectionId: string;
  profileId: string;
  sellerId: string;
  fallbackDate: string;
  syncedAt: string;
}) {
  const reportDate = input.row.date ?? input.fallbackDate;
  const campaignId = String(input.row.campaignId ?? "");
  const impressions = toNumber(input.row.impressions);
  const clicks = toNumber(input.row.clicks);
  const cost = toNumber(input.row.cost);
  const orders = toNumber(input.row.purchases14d);
  const sales = toNumber(input.row.sales14d);

  return {
    connection_id: input.connectionId,
    profile_id: input.profileId,
    seller_id: input.sellerId,
    campaign_id: campaignId,
    campaign_name: input.row.campaignName ?? null,
    report_date: reportDate,
    impressions,
    clicks,
    cost,
    sales,
    orders,
    acos: safeDivide(cost, sales, 100),
    roas: safeDivide(sales, cost),
    cpc: safeDivide(cost, clicks),
    ctr: safeDivide(clicks, impressions, 100),
    conversion_rate: safeDivide(orders, clicks, 100),
    raw_data: input.row,
    last_synced_at: input.syncedAt,
    updated_at: input.syncedAt
  };
}

function toSearchTermMetricInsertRow(input: {
  row: RawSearchTermMetricRow;
  connectionId: string;
  profileId: string;
  sellerId: string;
  fallbackDate: string;
  syncedAt: string;
}) {
  const base = toMetricInsertRow(input);

  return {
    ...base,
    ad_group_id: String(input.row.adGroupId ?? ""),
    ad_group_name: input.row.adGroupName ?? null,
    keyword_id: input.row.keywordId == null ? null : String(input.row.keywordId),
    keyword: input.row.keyword ?? null,
    match_type: input.row.matchType ?? null,
    targeting: input.row.targeting ?? null,
    search_term: input.row.searchTerm ?? ""
  };
}

function toAdvertisedProductMetricInsertRow(input: {
  row: RawAdvertisedProductMetricRow;
  connectionId: string;
  profileId: string;
  sellerId: string;
  fallbackDate: string;
  syncedAt: string;
}) {
  const base = toMetricInsertRow(input);

  return {
    ...base,
    ad_group_id: String(input.row.adGroupId ?? ""),
    ad_group_name: input.row.adGroupName ?? null,
    ad_id: input.row.adId == null ? null : String(input.row.adId),
    advertised_asin: input.row.advertisedAsin ?? "",
    advertised_sku: input.row.advertisedSku ?? null
  };
}

function toSafeMetric(row: CampaignMetricRow): SafeAmazonAdsCampaignDailyMetric {
  return {
    campaignId: row.campaign_id,
    campaignName: row.campaign_name,
    reportDate: row.report_date,
    impressions: row.impressions,
    clicks: row.clicks,
    cost: row.cost,
    sales: row.sales,
    orders: row.orders,
    acos: row.acos,
    roas: row.roas,
    cpc: row.cpc,
    ctr: row.ctr,
    conversionRate: row.conversion_rate,
    lastSyncedAt: row.last_synced_at
  };
}

function toSafeSearchTermMetric(row: SearchTermMetricRow): SafeAmazonAdsSearchTermDailyMetric {
  return {
    campaignId: row.campaign_id,
    campaignName: row.campaign_name,
    adGroupId: row.ad_group_id,
    adGroupName: row.ad_group_name,
    keywordId: row.keyword_id,
    keyword: row.keyword,
    matchType: row.match_type,
    targeting: row.targeting,
    searchTerm: row.search_term,
    reportDate: row.report_date,
    impressions: row.impressions,
    clicks: row.clicks,
    cost: row.cost,
    sales: row.sales,
    orders: row.orders,
    acos: row.acos,
    roas: row.roas,
    cpc: row.cpc,
    ctr: row.ctr,
    conversionRate: row.conversion_rate,
    lastSyncedAt: row.last_synced_at
  };
}

function toSafeAdvertisedProductMetric(row: AdvertisedProductMetricRow): SafeAmazonAdsAdvertisedProductDailyMetric {
  return {
    campaignId: row.campaign_id,
    campaignName: row.campaign_name,
    adGroupId: row.ad_group_id,
    adGroupName: row.ad_group_name,
    adId: row.ad_id,
    advertisedAsin: row.advertised_asin,
    advertisedSku: row.advertised_sku,
    reportDate: row.report_date,
    impressions: row.impressions,
    clicks: row.clicks,
    cost: row.cost,
    sales: row.sales,
    orders: row.orders,
    acos: row.acos,
    roas: row.roas,
    cpc: row.cpc,
    ctr: row.ctr,
    conversionRate: row.conversion_rate,
    lastSyncedAt: row.last_synced_at
  };
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function createAccumulator(): MetricAccumulator {
  return {
    impressions: 0,
    clicks: 0,
    cost: 0,
    sales: 0,
    orders: 0
  };
}

function addMetricRow(accumulator: MetricAccumulator, row: AggregatableMetricRow): void {
  accumulator.impressions += toNumber(row.impressions);
  accumulator.clicks += toNumber(row.clicks);
  accumulator.cost += toNumber(row.cost);
  accumulator.sales += toNumber(row.sales);
  accumulator.orders += toNumber(row.orders);
}

function summarizeAccumulator(accumulator: MetricAccumulator) {
  return {
    impressions: roundTwo(accumulator.impressions),
    clicks: roundTwo(accumulator.clicks),
    cost: roundTwo(accumulator.cost),
    sales: roundTwo(accumulator.sales),
    orders: roundTwo(accumulator.orders),
    ctr: roundTwo(safeDivide(accumulator.clicks, accumulator.impressions, 100) ?? 0),
    cpc: roundTwo(safeDivide(accumulator.cost, accumulator.clicks) ?? 0),
    acos:
      accumulator.sales > 0
        ? roundTwo(safeDivide(accumulator.cost, accumulator.sales, 100) ?? 0)
        : null,
    roas:
      accumulator.cost > 0
        ? roundTwo(safeDivide(accumulator.sales, accumulator.cost) ?? 0)
        : null,
    conversionRate: roundTwo(safeDivide(accumulator.orders, accumulator.clicks, 100) ?? 0)
  };
}

export async function requestSponsoredProductsCampaignReport(input: {
  accessToken: string;
  region: AmazonAdsRegion;
  profileId: string;
  connectionId: string;
  sellerId: string;
  date: string;
}): Promise<{ jobId: string; reportId: string; status: string }> {
  const endpoint = "/reporting/reports";
  const body = {
    name: `SP campaign daily performance ${input.date}`,
    startDate: input.date,
    endDate: input.date,
    configuration: {
      adProduct: "SPONSORED_PRODUCTS",
      reportTypeId: "spCampaigns",
      groupBy: ["campaign"],
      timeUnit: "DAILY",
      format: "GZIP_JSON",
      columns: [
        "date",
        "campaignId",
        "campaignName",
        "impressions",
        "clicks",
        "cost",
        "purchases14d",
        "sales14d"
      ]
    }
  };

  const response = await retry(() =>
    axios.post<CreateReportResponse>(`${AMAZON_ADS_API_ENDPOINTS[input.region]}${endpoint}`, body, {
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Amazon-Advertising-API-ClientId": process.env.AMAZON_ADS_CLIENT_ID ?? "",
        "Amazon-Advertising-API-Scope": input.profileId,
        "Content-Type": "application/vnd.createasyncreportrequest.v3+json",
        Accept: "application/vnd.createasyncreportresponse.v3+json"
      }
    })
  );

  await logAmazonAdsApiCall({
    connectionId: input.connectionId,
    endpoint,
    method: "POST",
    statusCode: response.status,
    success: true
  });

  const reportId = response.data.reportId ?? response.data.report_id;

  if (!reportId) {
    throw new Error("Amazon Ads did not return a reportId.");
  }

  const status = response.data.status ?? "PENDING";
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .insert({
      connection_id: input.connectionId,
      profile_id: input.profileId,
      seller_id: input.sellerId,
      report_id: reportId,
      report_type: "spCampaigns",
      ad_product: "SPONSORED_PRODUCTS",
      start_date: input.date,
      end_date: input.date,
      status,
      requested_at: new Date().toISOString()
    })
    .select("id")
    .single<{ id: string }>();

  if (error || !data) {
    if (error) {
      logSafeAmazonAdsSupabaseError("Could not save Amazon Ads report job.", error);
    }
    throw new Error("Could not save Amazon Ads report job.");
  }

  return {
    jobId: data.id,
    reportId,
    status
  };
}

export async function requestSponsoredProductsSearchTermReport(input: {
  accessToken: string;
  region: AmazonAdsRegion;
  profileId: string;
  connectionId: string;
  sellerId: string;
  date: string;
}): Promise<{ jobId: string; reportId: string; status: string }> {
  const endpoint = "/reporting/reports";
  const body = {
    name: `SP search term daily performance ${input.date}`,
    startDate: input.date,
    endDate: input.date,
    configuration: {
      adProduct: "SPONSORED_PRODUCTS",
      reportTypeId: "spSearchTerm",
      groupBy: ["searchTerm"],
      timeUnit: "DAILY",
      format: "GZIP_JSON",
      columns: [
        "date",
        "campaignId",
        "campaignName",
        "adGroupId",
        "adGroupName",
        "keywordId",
        "keyword",
        "matchType",
        "targeting",
        "searchTerm",
        "impressions",
        "clicks",
        "cost",
        "purchases14d",
        "sales14d"
      ]
    }
  };

  const response = await retry(() =>
    axios.post<CreateReportResponse>(`${AMAZON_ADS_API_ENDPOINTS[input.region]}${endpoint}`, body, {
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Amazon-Advertising-API-ClientId": process.env.AMAZON_ADS_CLIENT_ID ?? "",
        "Amazon-Advertising-API-Scope": input.profileId,
        "Content-Type": "application/vnd.createasyncreportrequest.v3+json",
        Accept: "application/vnd.createasyncreportresponse.v3+json"
      }
    })
  );

  await logAmazonAdsApiCall({
    connectionId: input.connectionId,
    endpoint,
    method: "POST",
    statusCode: response.status,
    success: true
  });

  const reportId = response.data.reportId ?? response.data.report_id;

  if (!reportId) {
    throw new Error("Amazon Ads did not return a reportId.");
  }

  const status = response.data.status ?? "PENDING";
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .insert({
      connection_id: input.connectionId,
      profile_id: input.profileId,
      seller_id: input.sellerId,
      report_id: reportId,
      report_type: "spSearchTerm",
      ad_product: "SPONSORED_PRODUCTS",
      start_date: input.date,
      end_date: input.date,
      status,
      requested_at: new Date().toISOString()
    })
    .select("id")
    .single<{ id: string }>();

  if (error || !data) {
    if (error) {
      logSafeAmazonAdsSupabaseError("Could not save Amazon Ads search term report job.", error);
    }
    throw new Error("Could not save Amazon Ads search term report job.");
  }

  return {
    jobId: data.id,
    reportId,
    status
  };
}

// The "Advertised Product" report is the only Sponsored Products report type
// that ties spend/sales to a specific ASIN/SKU (via groupBy: ["advertiser"]),
// which is what makes real per-order/per-product ad-spend attribution
// possible -- the campaign and search-term reports above have no product
// dimension at all. Column/groupBy names here follow the same Ads Reporting
// API v3 request shape already proven working for the two report types
// above; if Amazon rejects a column name, the raw error is logged and
// surfaced (never guessed past) the same way the Brand Store probe surfaces
// Amazon's raw responses, so a real fix is one round-trip away, not several.
export async function requestSponsoredProductsAdvertisedProductReport(input: {
  accessToken: string;
  region: AmazonAdsRegion;
  profileId: string;
  connectionId: string;
  sellerId: string;
  date: string;
}): Promise<{ jobId: string; reportId: string; status: string }> {
  const endpoint = "/reporting/reports";
  const body = {
    name: `SP advertised product daily performance ${input.date}`,
    startDate: input.date,
    endDate: input.date,
    configuration: {
      adProduct: "SPONSORED_PRODUCTS",
      reportTypeId: "spAdvertisedProduct",
      groupBy: ["advertiser"],
      timeUnit: "DAILY",
      format: "GZIP_JSON",
      columns: [
        "date",
        "campaignId",
        "campaignName",
        "adGroupId",
        "adGroupName",
        "adId",
        "advertisedAsin",
        "advertisedSku",
        "impressions",
        "clicks",
        "cost",
        "purchases14d",
        "sales14d"
      ]
    }
  };

  const response = await retry(() =>
    axios.post<CreateReportResponse>(`${AMAZON_ADS_API_ENDPOINTS[input.region]}${endpoint}`, body, {
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Amazon-Advertising-API-ClientId": process.env.AMAZON_ADS_CLIENT_ID ?? "",
        "Amazon-Advertising-API-Scope": input.profileId,
        "Content-Type": "application/vnd.createasyncreportrequest.v3+json",
        Accept: "application/vnd.createasyncreportresponse.v3+json"
      }
    })
  );

  await logAmazonAdsApiCall({
    connectionId: input.connectionId,
    endpoint,
    method: "POST",
    statusCode: response.status,
    success: true
  });

  const reportId = response.data.reportId ?? response.data.report_id;

  if (!reportId) {
    throw new Error("Amazon Ads did not return a reportId.");
  }

  const status = response.data.status ?? "PENDING";
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .insert({
      connection_id: input.connectionId,
      profile_id: input.profileId,
      seller_id: input.sellerId,
      report_id: reportId,
      report_type: "spAdvertisedProduct",
      ad_product: "SPONSORED_PRODUCTS",
      start_date: input.date,
      end_date: input.date,
      status,
      requested_at: new Date().toISOString()
    })
    .select("id")
    .single<{ id: string }>();

  if (error || !data) {
    if (error) {
      logSafeAmazonAdsSupabaseError("Could not save Amazon Ads advertised product report job.", error);
    }
    throw new Error("Could not save Amazon Ads advertised product report job.");
  }

  return {
    jobId: data.id,
    reportId,
    status
  };
}

export async function hasCampaignMetricsForDate(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  date: string;
}): Promise<boolean> {
  const { data, error } = await supabase
    .from("amazon_ads_campaign_daily_metrics")
    .select("campaign_id")
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_date", input.date)
    .limit(1)
    .maybeSingle<{ campaign_id: string }>();

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not check existing Amazon Ads campaign metrics.", error);
    throw new Error("Could not check existing Amazon Ads campaign metrics.");
  }

  return Boolean(data);
}

export async function hasActiveCampaignReportJobForDate(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  date: string;
}): Promise<boolean> {
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .select("id, status")
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_type", "spCampaigns")
    .eq("start_date", input.date)
    .eq("end_date", input.date);

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not check existing Amazon Ads report jobs.", error);
    throw new Error("Could not check existing Amazon Ads report jobs.");
  }

  return (data ?? []).some((job) => ACTIVE_REPORT_STATUSES.includes(String(job.status).toUpperCase()));
}

export async function hasCampaignReportJobForDate(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  date: string;
}): Promise<boolean> {
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .select("id")
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_type", "spCampaigns")
    .eq("start_date", input.date)
    .eq("end_date", input.date)
    .limit(1)
    .maybeSingle<{ id: string }>();

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not check Amazon Ads report job for date.", error);
    throw new Error("Could not check existing Amazon Ads report jobs.");
  }

  return Boolean(data);
}

export async function hasSearchTermMetricsForDate(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  date: string;
}): Promise<boolean> {
  const { data, error } = await supabase
    .from("amazon_ads_search_term_daily_metrics")
    .select("search_term")
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_date", input.date)
    .limit(1)
    .maybeSingle<{ search_term: string }>();

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not check existing Amazon Ads search term metrics.", error);
    throw new Error("Could not check existing Amazon Ads search term metrics.");
  }

  return Boolean(data);
}

export async function hasSearchTermReportJobForDate(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  date: string;
}): Promise<boolean> {
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .select("id")
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_type", "spSearchTerm")
    .eq("start_date", input.date)
    .eq("end_date", input.date)
    .limit(1)
    .maybeSingle<{ id: string }>();

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not check Amazon Ads search term report job for date.", error);
    throw new Error("Could not check existing Amazon Ads search term report jobs.");
  }

  return Boolean(data);
}

export async function hasAdvertisedProductMetricsForDate(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  date: string;
}): Promise<boolean> {
  const { data, error } = await supabase
    .from("amazon_ads_advertised_product_daily_metrics")
    .select("advertised_asin")
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_date", input.date)
    .limit(1)
    .maybeSingle<{ advertised_asin: string }>();

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not check existing Amazon Ads advertised product metrics.", error);
    throw new Error("Could not check existing Amazon Ads advertised product metrics.");
  }

  return Boolean(data);
}

export async function hasAdvertisedProductReportJobForDate(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  date: string;
}): Promise<boolean> {
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .select("id")
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_type", "spAdvertisedProduct")
    .eq("start_date", input.date)
    .eq("end_date", input.date)
    .limit(1)
    .maybeSingle<{ id: string }>();

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not check Amazon Ads advertised product report job for date.", error);
    throw new Error("Could not check existing Amazon Ads advertised product report jobs.");
  }

  return Boolean(data);
}

export async function loadAmazonAdsReportJob(jobId: string): Promise<AmazonAdsReportJob> {
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .select(
      "id, connection_id, profile_id, seller_id, report_id, report_type, ad_product, start_date, end_date, status, report_url, failure_reason, requested_at, completed_at"
    )
    .eq("id", jobId)
    .single<AmazonAdsReportJob>();

  if (error || !data) {
    if (error) {
      logSafeAmazonAdsSupabaseError("Could not load Amazon Ads report job.", error);
    }
    throw new Error("Amazon Ads report job was not found.");
  }

  return data;
}

export async function listProcessableCampaignReportJobs(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  limit: number;
}): Promise<AmazonAdsReportJob[]> {
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .select(
      "id, connection_id, profile_id, seller_id, report_id, report_type, ad_product, start_date, end_date, status, report_url, failure_reason, requested_at, completed_at"
    )
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_type", "spCampaigns")
    .order("requested_at", { ascending: false })
    .limit(Math.max(input.limit * 3, input.limit));

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not list Amazon Ads report jobs.", error);
    throw new Error("Could not list Amazon Ads report jobs.");
  }

  return ((data ?? []) as AmazonAdsReportJob[])
    .filter((job) => !FINISHED_REPORT_STATUSES.includes(job.status.toUpperCase()))
    .slice(0, input.limit);
}

export async function listProcessableSearchTermReportJobs(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  limit: number;
}): Promise<AmazonAdsReportJob[]> {
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .select(
      "id, connection_id, profile_id, seller_id, report_id, report_type, ad_product, start_date, end_date, status, report_url, failure_reason, requested_at, completed_at"
    )
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_type", "spSearchTerm")
    .order("requested_at", { ascending: false })
    .limit(Math.max(input.limit * 3, input.limit));

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not list Amazon Ads search term report jobs.", error);
    throw new Error("Could not list Amazon Ads search term report jobs.");
  }

  return ((data ?? []) as AmazonAdsReportJob[])
    .filter((job) => !FINISHED_REPORT_STATUSES.includes(job.status.toUpperCase()))
    .slice(0, input.limit);
}

export async function listProcessableAdvertisedProductReportJobs(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  limit: number;
}): Promise<AmazonAdsReportJob[]> {
  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .select(
      "id, connection_id, profile_id, seller_id, report_id, report_type, ad_product, start_date, end_date, status, report_url, failure_reason, requested_at, completed_at"
    )
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .eq("report_type", "spAdvertisedProduct")
    .order("requested_at", { ascending: false })
    .limit(Math.max(input.limit * 3, input.limit));

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not list Amazon Ads advertised product report jobs.", error);
    throw new Error("Could not list Amazon Ads advertised product report jobs.");
  }

  return ((data ?? []) as AmazonAdsReportJob[])
    .filter((job) => !FINISHED_REPORT_STATUSES.includes(job.status.toUpperCase()))
    .slice(0, input.limit);
}

export async function loadAmazonAdsConnectionById(connectionId: string): Promise<AmazonAdsConnection> {
  const { data, error } = await supabase
    .from("amazon_ads_connections")
    .select("*")
    .eq("id", connectionId)
    .single<AmazonAdsConnection>();

  if (error || !data) {
    if (error) {
      logSafeAmazonAdsSupabaseError("Could not load Amazon Ads connection for report job.", error);
    }
    throw new Error("Amazon Ads connection was not found.");
  }

  return data;
}

export async function refreshAmazonAdsReportJobStatus(input: {
  accessToken: string;
  region: AmazonAdsRegion;
  job: AmazonAdsReportJob;
}): Promise<AmazonAdsReportJob> {
  const endpoint = `/reporting/reports/${input.job.report_id}`;
  const response = await retry(() =>
    axios.get<ReportStatusResponse>(`${AMAZON_ADS_API_ENDPOINTS[input.region]}${endpoint}`, {
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Amazon-Advertising-API-ClientId": process.env.AMAZON_ADS_CLIENT_ID ?? "",
        "Amazon-Advertising-API-Scope": input.job.profile_id,
        Accept: "application/vnd.getasyncreportresponse.v3+json"
      }
    })
  );

  await logAmazonAdsApiCall({
    connectionId: input.job.connection_id,
    endpoint,
    method: "GET",
    statusCode: response.status,
    success: true
  });

  const status = response.data.status ?? input.job.status;
  const reportUrl = response.data.url ?? response.data.location ?? input.job.report_url;
  const failureReason = response.data.failureReason ?? response.data.failure_reason ?? input.job.failure_reason;
  const completedAt =
    status.toUpperCase() === "COMPLETED" && !input.job.completed_at
      ? new Date().toISOString()
      : input.job.completed_at;

  const { data, error } = await supabase
    .from("amazon_ads_report_jobs")
    .update({
      status,
      report_url: reportUrl ?? null,
      failure_reason: failureReason ?? null,
      completed_at: completedAt
    })
    .eq("id", input.job.id)
    .select(
      "id, connection_id, profile_id, seller_id, report_id, report_type, ad_product, start_date, end_date, status, report_url, failure_reason, requested_at, completed_at"
    )
    .single<AmazonAdsReportJob>();

  if (error || !data) {
    if (error) {
      logSafeAmazonAdsSupabaseError("Could not update Amazon Ads report job.", error);
    }
    throw new Error("Could not update Amazon Ads report job.");
  }

  return data;
}

export async function downloadAndSaveCampaignReport(job: AmazonAdsReportJob): Promise<number> {
  if (job.status.toUpperCase() !== "COMPLETED" || !job.report_url) {
    return 0;
  }

  const response = await axios.get<ArrayBuffer>(job.report_url, {
    responseType: "arraybuffer"
  });
  const rows = parseGzipJsonRows(Buffer.from(response.data));
  const syncedAt = new Date().toISOString();
  const insertRows = rows
    .map((row) =>
      toMetricInsertRow({
        row,
        connectionId: job.connection_id,
        profileId: job.profile_id,
        sellerId: job.seller_id ?? "default",
        fallbackDate: job.start_date,
        syncedAt
      })
    )
    .filter((row) => row.campaign_id.length > 0);

  if (insertRows.length === 0) {
    return 0;
  }

  const { error } = await supabase.from("amazon_ads_campaign_daily_metrics").upsert(insertRows, {
    onConflict: "profile_id,campaign_id,report_date"
  });

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not save Amazon Ads campaign daily metrics.", error);
    throw new Error("Could not save Amazon Ads campaign daily metrics.");
  }

  return insertRows.length;
}

type SearchTermInsertRow = ReturnType<typeof toSearchTermMetricInsertRow>;

// Amazon's search term report can list more than one row for the exact same
// campaign + ad group + search term + date (for example when two different
// keywords, or a keyword and an auto-targeting rule, both matched the same
// customer search term). Our table's unique key is only
// (profile_id, report_date, campaign_id, ad_group_id, search_term), so two
// such rows collide on that key. Postgres's ON CONFLICT DO UPDATE cannot
// update the same target row twice within one upsert command, and rejects
// the whole batch with "ON CONFLICT DO UPDATE command cannot affect row a
// second time" when that happens. To keep every row's data instead of
// dropping the batch, merge same-key rows together (summing their metrics)
// before upserting.
function mergeDuplicateSearchTermInsertRows(rows: SearchTermInsertRow[]): SearchTermInsertRow[] {
  const merged = new Map<string, SearchTermInsertRow>();

  for (const row of rows) {
    const key = `${row.profile_id}::${row.report_date}::${row.campaign_id}::${row.ad_group_id}::${row.search_term}`;
    const existing = merged.get(key);

    if (!existing) {
      merged.set(key, row);
      continue;
    }

    const impressions = existing.impressions + row.impressions;
    const clicks = existing.clicks + row.clicks;
    const cost = existing.cost + row.cost;
    const sales = existing.sales + row.sales;
    const orders = existing.orders + row.orders;

    merged.set(key, {
      ...existing,
      impressions,
      clicks,
      cost,
      sales,
      orders,
      acos: safeDivide(cost, sales, 100),
      roas: safeDivide(sales, cost),
      cpc: safeDivide(cost, clicks),
      ctr: safeDivide(clicks, impressions, 100),
      conversion_rate: safeDivide(orders, clicks, 100),
      // Keep the most recent row's raw Amazon payload for reference; the
      // summed metrics above are what matters for reporting.
      raw_data: row.raw_data,
      last_synced_at: row.last_synced_at,
      updated_at: row.updated_at
    });
  }

  return Array.from(merged.values());
}

export async function downloadAndSaveSearchTermReport(job: AmazonAdsReportJob): Promise<number> {
  if (job.report_type !== "spSearchTerm") {
    throw new Error("This report job is not a Sponsored Products search term report.");
  }

  if (job.status.toUpperCase() !== "COMPLETED" || !job.report_url) {
    return 0;
  }

  const response = await axios.get<ArrayBuffer>(job.report_url, {
    responseType: "arraybuffer"
  });
  const rows = parseGzipJsonSearchTermRows(Buffer.from(response.data));
  const syncedAt = new Date().toISOString();
  const insertRows = rows
    .map((row) =>
      toSearchTermMetricInsertRow({
        row,
        connectionId: job.connection_id,
        profileId: job.profile_id,
        sellerId: job.seller_id ?? "default",
        fallbackDate: job.start_date,
        syncedAt
      })
    )
    .filter((row) => row.campaign_id.length > 0 && row.ad_group_id.length > 0 && row.search_term.length > 0);

  if (insertRows.length === 0) {
    return 0;
  }

  const mergedRows = mergeDuplicateSearchTermInsertRows(insertRows);

  const { error } = await supabase.from("amazon_ads_search_term_daily_metrics").upsert(mergedRows, {
    onConflict: "profile_id,report_date,campaign_id,ad_group_id,search_term"
  });

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not save Amazon Ads search term daily metrics.", error);
    throw new Error("Could not save Amazon Ads search term daily metrics.");
  }

  return mergedRows.length;
}

type AdvertisedProductInsertRow = ReturnType<typeof toAdvertisedProductMetricInsertRow>;

// Same reasoning as mergeDuplicateSearchTermInsertRows above: Amazon can
// return more than one row for the same campaign + ad group + advertised
// ASIN on the same day (e.g. two different ads in the same ad group
// promoting the same product), which would collide on our table's unique
// key and make ON CONFLICT DO UPDATE reject the whole batch. Merge same-key
// rows (summing their metrics) before upserting, same as search terms.
function mergeDuplicateAdvertisedProductInsertRows(rows: AdvertisedProductInsertRow[]): AdvertisedProductInsertRow[] {
  const merged = new Map<string, AdvertisedProductInsertRow>();

  for (const row of rows) {
    const key = `${row.profile_id}::${row.report_date}::${row.campaign_id}::${row.ad_group_id}::${row.advertised_asin}`;
    const existing = merged.get(key);

    if (!existing) {
      merged.set(key, row);
      continue;
    }

    const impressions = existing.impressions + row.impressions;
    const clicks = existing.clicks + row.clicks;
    const cost = existing.cost + row.cost;
    const sales = existing.sales + row.sales;
    const orders = existing.orders + row.orders;

    merged.set(key, {
      ...existing,
      impressions,
      clicks,
      cost,
      sales,
      orders,
      acos: safeDivide(cost, sales, 100),
      roas: safeDivide(sales, cost),
      cpc: safeDivide(cost, clicks),
      ctr: safeDivide(clicks, impressions, 100),
      conversion_rate: safeDivide(orders, clicks, 100),
      raw_data: row.raw_data,
      last_synced_at: row.last_synced_at,
      updated_at: row.updated_at
    });
  }

  return Array.from(merged.values());
}

export async function downloadAndSaveAdvertisedProductReport(job: AmazonAdsReportJob): Promise<number> {
  if (job.report_type !== "spAdvertisedProduct") {
    throw new Error("This report job is not a Sponsored Products advertised product report.");
  }

  if (job.status.toUpperCase() !== "COMPLETED" || !job.report_url) {
    return 0;
  }

  const response = await axios.get<ArrayBuffer>(job.report_url, {
    responseType: "arraybuffer"
  });
  const rows = parseGzipJsonAdvertisedProductRows(Buffer.from(response.data));
  const syncedAt = new Date().toISOString();
  const insertRows = rows
    .map((row) =>
      toAdvertisedProductMetricInsertRow({
        row,
        connectionId: job.connection_id,
        profileId: job.profile_id,
        sellerId: job.seller_id ?? "default",
        fallbackDate: job.start_date,
        syncedAt
      })
    )
    .filter((row) => row.campaign_id.length > 0 && row.ad_group_id.length > 0 && row.advertised_asin.length > 0);

  if (insertRows.length === 0) {
    return 0;
  }

  const mergedRows = mergeDuplicateAdvertisedProductInsertRows(insertRows);

  const { error } = await supabase.from("amazon_ads_advertised_product_daily_metrics").upsert(mergedRows, {
    onConflict: "profile_id,report_date,campaign_id,ad_group_id,advertised_asin"
  });

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not save Amazon Ads advertised product daily metrics.", error);
    throw new Error("Could not save Amazon Ads advertised product daily metrics.");
  }

  return mergedRows.length;
}

export async function markAmazonAdsReportJobSynced(jobId: string): Promise<void> {
  const { error } = await supabase
    .from("amazon_ads_report_jobs")
    .update({
      status: "SYNCED",
      completed_at: new Date().toISOString()
    })
    .eq("id", jobId);

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not mark Amazon Ads report job as synced.", error);
    throw new Error("Could not mark Amazon Ads report job as synced.");
  }
}

export async function listCampaignDailyMetrics(input: {
  connectionId: string;
  profileId: string;
  date?: string;
}): Promise<{ date: string | null; metrics: SafeAmazonAdsCampaignDailyMetric[] }> {
  let reportDate = input.date;

  if (!reportDate) {
    const { data: latest, error: latestError } = await supabase
      .from("amazon_ads_campaign_daily_metrics")
      .select("report_date")
      .eq("connection_id", input.connectionId)
      .eq("profile_id", input.profileId)
      .order("report_date", { ascending: false })
      .limit(1)
      .maybeSingle<{ report_date: string }>();

    if (latestError) {
      logSafeAmazonAdsSupabaseError("Could not find latest Amazon Ads campaign metrics date.", latestError);
      throw new Error("Could not load Amazon Ads campaign daily metrics.");
    }

    reportDate = latest?.report_date;
  }

  if (!reportDate) {
    return {
      date: null,
      metrics: []
    };
  }

  const { data, error } = await supabase
    .from("amazon_ads_campaign_daily_metrics")
    .select(
      "campaign_id, campaign_name, report_date, impressions, clicks, cost, sales, orders, acos, roas, cpc, ctr, conversion_rate, last_synced_at"
    )
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("report_date", reportDate)
    .order("campaign_name", { ascending: true });

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not load Amazon Ads campaign daily metrics.", error);
    throw new Error("Could not load Amazon Ads campaign daily metrics.");
  }

  return {
    date: reportDate,
    metrics: ((data ?? []) as CampaignMetricRow[]).map(toSafeMetric)
  };
}

export async function listSearchTermDailyMetrics(input: {
  connectionId: string;
  profileId: string;
  date?: string;
}): Promise<{ date: string | null; metrics: SafeAmazonAdsSearchTermDailyMetric[] }> {
  let reportDate = input.date;

  if (!reportDate) {
    const { data: latest, error: latestError } = await supabase
      .from("amazon_ads_search_term_daily_metrics")
      .select("report_date")
      .eq("connection_id", input.connectionId)
      .eq("profile_id", input.profileId)
      .order("report_date", { ascending: false })
      .limit(1)
      .maybeSingle<{ report_date: string }>();

    if (latestError) {
      logSafeAmazonAdsSupabaseError("Could not find latest Amazon Ads search term metrics date.", latestError);
      throw new Error("Could not load Amazon Ads search term daily metrics.");
    }

    reportDate = latest?.report_date;
  }

  if (!reportDate) {
    return {
      date: null,
      metrics: []
    };
  }

  const { data, error } = await supabase
    .from("amazon_ads_search_term_daily_metrics")
    .select(
      "campaign_id, campaign_name, ad_group_id, ad_group_name, keyword_id, keyword, match_type, targeting, search_term, report_date, impressions, clicks, cost, sales, orders, acos, roas, cpc, ctr, conversion_rate, last_synced_at"
    )
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("report_date", reportDate)
    .order("cost", { ascending: false });

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not load Amazon Ads search term daily metrics.", error);
    throw new Error("Could not load Amazon Ads search term daily metrics.");
  }

  return {
    date: reportDate,
    metrics: ((data ?? []) as SearchTermMetricRow[]).map(toSafeSearchTermMetric)
  };
}

export async function listAdvertisedProductDailyMetrics(input: {
  connectionId: string;
  profileId: string;
  date?: string;
}): Promise<{ date: string | null; metrics: SafeAmazonAdsAdvertisedProductDailyMetric[] }> {
  let reportDate = input.date;

  if (!reportDate) {
    const { data: latest, error: latestError } = await supabase
      .from("amazon_ads_advertised_product_daily_metrics")
      .select("report_date")
      .eq("connection_id", input.connectionId)
      .eq("profile_id", input.profileId)
      .order("report_date", { ascending: false })
      .limit(1)
      .maybeSingle<{ report_date: string }>();

    if (latestError) {
      logSafeAmazonAdsSupabaseError("Could not find latest Amazon Ads advertised product metrics date.", latestError);
      throw new Error("Could not load Amazon Ads advertised product daily metrics.");
    }

    reportDate = latest?.report_date;
  }

  if (!reportDate) {
    return {
      date: null,
      metrics: []
    };
  }

  const { data, error } = await supabase
    .from("amazon_ads_advertised_product_daily_metrics")
    .select(
      "campaign_id, campaign_name, ad_group_id, ad_group_name, ad_id, advertised_asin, advertised_sku, report_date, impressions, clicks, cost, sales, orders, acos, roas, cpc, ctr, conversion_rate, last_synced_at"
    )
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("report_date", reportDate)
    .order("cost", { ascending: false });

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not load Amazon Ads advertised product daily metrics.", error);
    throw new Error("Could not load Amazon Ads advertised product daily metrics.");
  }

  return {
    date: reportDate,
    metrics: ((data ?? []) as AdvertisedProductMetricRow[]).map(toSafeAdvertisedProductMetric)
  };
}

// Seller-scoped, date-range read for the order-economics module: it needs
// every day's per-ASIN spend/sales across a window (to blend ad spend into
// real orders placed in that window), not just one day at a time.
export async function listAdvertisedProductMetricsForDateRange(input: {
  sellerId: string;
  startDate: string;
  endDate: string;
}): Promise<SafeAmazonAdsAdvertisedProductDailyMetric[]> {
  const PAGE = 1000;
  const all: AdvertisedProductMetricRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("amazon_ads_advertised_product_daily_metrics")
      .select(
        "campaign_id, campaign_name, ad_group_id, ad_group_name, ad_id, advertised_asin, advertised_sku, report_date, impressions, clicks, cost, sales, orders, acos, roas, cpc, ctr, conversion_rate, last_synced_at"
      )
      .eq("seller_id", input.sellerId)
      .gte("report_date", input.startDate)
      .lte("report_date", input.endDate)
      .order("report_date", { ascending: true })
      .order("ad_id", { ascending: true })
      .range(from, from + PAGE - 1);

    if (error) {
      logSafeAmazonAdsSupabaseError("Could not load Amazon Ads advertised product metrics for date range.", error);
      throw new Error("Could not load Amazon Ads advertised product metrics for date range.");
    }

    const rows = (data ?? []) as AdvertisedProductMetricRow[];
    all.push(...rows);
    if (rows.length < PAGE) break;
  }

  return all.map(toSafeAdvertisedProductMetric);
}

// The earliest date this seller has any real per-ASIN ad spend data at all.
// Used to tell the founder honestly when an order shows ₹0 ad spend because
// there genuinely was none that day, versus because this report type didn't
// exist yet when that order happened (it only started syncing 2026-09-22).
export async function getEarliestAdvertisedProductMetricDate(sellerId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("amazon_ads_advertised_product_daily_metrics")
    .select("report_date")
    .eq("seller_id", sellerId)
    .order("report_date", { ascending: true })
    .limit(1);

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not load earliest advertised product metric date.", error);
    return null;
  }

  const row = Array.isArray(data) && data[0] ? (data[0] as { report_date?: string }).report_date : null;
  return row ?? null;
}

function isAsinSearchTerm(searchTerm: string): boolean {
  return /^B[A-Z0-9]{9}$/i.test(searchTerm.trim());
}

function toSearchTermSummaryRow(
  accumulator: MetricAccumulator & {
    searchTerm: string;
    campaignId: string;
    campaignName: string | null;
    adGroupId: string;
    adGroupName: string | null;
  }
): AmazonAdsSearchTermSummaryRow {
  return {
    searchTerm: accumulator.searchTerm,
    campaignId: accumulator.campaignId,
    campaignName: accumulator.campaignName,
    adGroupId: accumulator.adGroupId,
    adGroupName: accumulator.adGroupName,
    ...summarizeAccumulator(accumulator)
  };
}

export async function getSearchTermSummary(input: {
  sellerId: string;
  days: number;
}): Promise<AmazonAdsSearchTermSummary> {
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - (input.days - 1) * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const { data, error } = await supabase
    .from("amazon_ads_search_term_daily_metrics")
    .select(
      "campaign_id, campaign_name, ad_group_id, ad_group_name, search_term, impressions, clicks, cost, sales, orders"
    )
    .eq("seller_id", input.sellerId)
    .gte("report_date", startDate)
    .lte("report_date", endDate);

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not load Amazon Ads search term summary metrics.", error);
    throw new Error("Could not load Amazon Ads search term summary.");
  }

  const totalsAccumulator = createAccumulator();
  const grouped = new Map<
    string,
    MetricAccumulator & {
      searchTerm: string;
      campaignId: string;
      campaignName: string | null;
      adGroupId: string;
      adGroupName: string | null;
    }
  >();

  for (const row of (data ?? []) as SearchTermSummaryMetricRow[]) {
    addMetricRow(totalsAccumulator, row);

    const searchTerm = row.search_term;
    const campaignId = row.campaign_id;
    const adGroupId = row.ad_group_id;
    const key = `${searchTerm}::${campaignId}::${adGroupId}`;
    const accumulator =
      grouped.get(key) ??
      {
        ...createAccumulator(),
        searchTerm,
        campaignId,
        campaignName: row.campaign_name,
        adGroupId,
        adGroupName: row.ad_group_name
      };

    addMetricRow(accumulator, row);
    accumulator.campaignName = accumulator.campaignName ?? row.campaign_name;
    accumulator.adGroupName = accumulator.adGroupName ?? row.ad_group_name;
    grouped.set(key, accumulator);
  }

  const rows = Array.from(grouped.values()).map((accumulator) => toSearchTermSummaryRow(accumulator));

  return {
    totals: summarizeAccumulator(totalsAccumulator),
    wastedSearchTerms: rows
      .filter((row) => row.cost > 0 && row.sales === 0)
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 50),
    convertingSearchTerms: rows
      .filter((row) => row.orders > 0 || row.sales > 0)
      .sort((a, b) => b.sales - a.sales)
      .slice(0, 50),
    highClickNoSaleTerms: rows
      .filter((row) => row.clicks >= 5 && row.sales === 0)
      .sort((a, b) => b.clicks - a.clicks)
      .slice(0, 50),
    asinSearchTerms: rows
      .filter((row) => isAsinSearchTerm(row.searchTerm))
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 50),
    topSpendTerms: [...rows].sort((a, b) => b.cost - a.cost).slice(0, 50)
  };
}

// Added 2026-10-05 for the Listing Optimizer's Keyword Score: when the founder hasn't typed a
// high-volume keyword list by hand for a SKU, this derives a real one from that ASIN's own
// Amazon Ads data instead of leaving the field manual-only. This is official Ads Reporting API
// data already synced into this app (no scrape, no guess) -- but it has a real limit worth
// being honest about: Sponsored Products reports have no single row that carries both "this
// search term" AND "this ASIN" together, so this joins two report types on (campaign_id,
// ad_group_id) as a proxy for "this ad group advertises this ASIN." That's a safe assumption
// only when each ad group advertises one product, which is the common/recommended Sponsored
// Products setup but not something Amazon enforces -- if an ad group ever advertises more than
// one ASIN, a search term converting for a *different* product in that same ad group could be
// misattributed here. Only search terms that drove at least one real order (orders > 0) are
// returned, never just a click.
export async function listConvertingKeywordsForAsin(input: {
  sellerId: string;
  asin: string;
  days: number;
  limit: number;
}): Promise<Array<{ keyword: string; cost: number; sales: number; orders: number; clicks: number }>> {
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - (Math.max(input.days, 1) - 1) * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const { data: advertisedRows, error: advertisedError } = await supabase
    .from("amazon_ads_advertised_product_daily_metrics")
    .select("campaign_id, ad_group_id")
    .eq("seller_id", input.sellerId)
    .eq("advertised_asin", input.asin)
    .gte("report_date", startDate)
    .lte("report_date", endDate);

  if (advertisedError) {
    logSafeAmazonAdsSupabaseError("Could not load advertised product metrics for keyword derivation.", advertisedError);
    return [];
  }

  const adGroupKeys = new Set(
    ((advertisedRows ?? []) as Array<{ campaign_id: string; ad_group_id: string }>).map(
      (row) => `${row.campaign_id}::${row.ad_group_id}`
    )
  );

  if (adGroupKeys.size === 0) {
    return [];
  }

  const { data: searchTermRows, error: searchTermError } = await supabase
    .from("amazon_ads_search_term_daily_metrics")
    .select("campaign_id, ad_group_id, search_term, cost, sales, orders, clicks")
    .eq("seller_id", input.sellerId)
    .gte("report_date", startDate)
    .lte("report_date", endDate);

  if (searchTermError) {
    logSafeAmazonAdsSupabaseError("Could not load search term metrics for keyword derivation.", searchTermError);
    return [];
  }

  const aggregated = new Map<string, { keyword: string; cost: number; sales: number; orders: number; clicks: number }>();

  for (const row of (searchTermRows ?? []) as Array<{
    campaign_id: string;
    ad_group_id: string;
    search_term: string | null;
    cost: number | string | null;
    sales: number | string | null;
    orders: number | string | null;
    clicks: number | string | null;
  }>) {
    const key = `${row.campaign_id}::${row.ad_group_id}`;
    if (!adGroupKeys.has(key)) continue;

    const orders = toNumber(row.orders);
    if (orders <= 0) continue; // converting, not just clicked

    const keyword = typeof row.search_term === "string" ? row.search_term.trim() : "";
    if (!keyword) continue;

    const existing = aggregated.get(keyword) ?? { keyword, cost: 0, sales: 0, orders: 0, clicks: 0 };
    existing.cost = roundTwo(existing.cost + toNumber(row.cost));
    existing.sales = roundTwo(existing.sales + toNumber(row.sales));
    existing.orders += orders;
    existing.clicks += toNumber(row.clicks);
    aggregated.set(keyword, existing);
  }

  return Array.from(aggregated.values())
    .sort((a, b) => b.sales - a.sales)
    .slice(0, Math.max(1, input.limit));
}

export async function getCampaignDashboardSummary(input: {
  connectionId: string;
  profileId: string;
  sellerId: string;
  days: number;
}): Promise<AmazonAdsDashboardSummary> {
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - (input.days - 1) * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const { data, error } = await supabase
    .from("amazon_ads_campaign_daily_metrics")
    .select("campaign_id, campaign_name, report_date, impressions, clicks, cost, sales, orders")
    .eq("connection_id", input.connectionId)
    .eq("profile_id", input.profileId)
    .eq("seller_id", input.sellerId)
    .gte("report_date", startDate)
    .lte("report_date", endDate)
    .order("report_date", { ascending: true });

  if (error) {
    logSafeAmazonAdsSupabaseError("Could not load Amazon Ads dashboard summary metrics.", error);
    throw new Error("Could not load Amazon Ads dashboard summary.");
  }

  const rows = (data ?? []) as DashboardMetricRow[];
  const totalsAccumulator = createAccumulator();
  const dailyMap = new Map<string, MetricAccumulator>();
  const campaignMap = new Map<string, MetricAccumulator & { campaignId: string; campaignName: string | null }>();
  let zeroSalesSpend = 0;

  for (const row of rows) {
    addMetricRow(totalsAccumulator, row);

    const dailyAccumulator = dailyMap.get(row.report_date) ?? createAccumulator();
    addMetricRow(dailyAccumulator, row);
    dailyMap.set(row.report_date, dailyAccumulator);

    const campaignAccumulator =
      campaignMap.get(row.campaign_id) ??
      {
        ...createAccumulator(),
        campaignId: row.campaign_id,
        campaignName: row.campaign_name
      };
    addMetricRow(campaignAccumulator, row);
    campaignAccumulator.campaignName = campaignAccumulator.campaignName ?? row.campaign_name;
    campaignMap.set(row.campaign_id, campaignAccumulator);

    const rowSales = toNumber(row.sales);
    const rowCost = toNumber(row.cost);
    if (rowSales <= 0 && rowCost > 0) {
      zeroSalesSpend += rowCost;
    }
  }

  const dailyTrend = Array.from(dailyMap.entries()).map(([date, accumulator]) => ({
    date,
    ...summarizeAccumulator(accumulator)
  }));
  const campaigns = Array.from(campaignMap.values())
    .map((accumulator) => ({
      campaignId: accumulator.campaignId,
      campaignName: accumulator.campaignName,
      ...summarizeAccumulator(accumulator)
    }))
    .sort((a, b) => b.cost - a.cost);

  const bestCampaignByClicks =
    campaigns.length > 0
      ? campaigns.reduce((best, campaign) => (campaign.clicks > best.clicks ? campaign : best), campaigns[0])
      : null;
  const highestSpendCampaign =
    campaigns.length > 0
      ? campaigns.reduce((highest, campaign) => (campaign.cost > highest.cost ? campaign : highest), campaigns[0])
      : null;

  return {
    dateRange: {
      startDate,
      endDate
    },
    totals: summarizeAccumulator(totalsAccumulator),
    dailyTrend,
    campaigns,
    bestCampaignByClicks,
    highestSpendCampaign,
    zeroSalesSpend: roundTwo(zeroSalesSpend)
  };
}

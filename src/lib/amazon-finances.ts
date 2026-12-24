import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { vancouverDay } from "@/lib/revenue";
import type { AmazonFinanceDaily } from "@/types/database";

// Aggregated money movement for one Vancouver day (optionally one SKU).
// Revenue numbers are positive; promos/refunds/fees are negative, so the
// contribution math is pure addition:
//   net revenue = gross + promos + refunds
//   CM1 = net revenue − COGS          (COGS joined from saved margin products)
//   CM2 = CM1 + referral + fba + other fees
//   CM3 = CM2 − ad spend              (ads not wired up yet)
export interface FinanceBucket {
  units: number;
  orders: number;
  gross: number;
  promos: number;
  refunds: number;
  refundUnits: number;
  referralFees: number;
  fbaFees: number;
  otherFees: number;
}

// Ordered-sales numbers (order-date basis — what Titan calls "Sales"),
// from the Sales API, independent of when Amazon posts the money.
export interface OrderedBucket {
  sales: number;
  units: number;
  orders: number;
}

export interface FinanceDay {
  totals: FinanceBucket;
  bySku: Record<string, FinanceBucket>;
  ordered?: {
    totals: OrderedBucket;
    bySku: Record<string, OrderedBucket>;
  };
}

// Covers all of last month even when opened at the end of this one.
export const AMAZON_FINANCE_BACKFILL_DAYS = 65;
const SYNC_STALE_MS = 10 * 60 * 1000;
const REFRESH_WINDOW_DAYS = 3; // re-aggregate recent days (events post late)
const PRODUCTS_STALE_MS = 24 * 60 * 60 * 1000;

export function emptyBucket(): FinanceBucket {
  return {
    units: 0,
    orders: 0,
    gross: 0,
    promos: 0,
    refunds: 0,
    refundUnits: 0,
    referralFees: 0,
    fbaFees: 0,
    otherFees: 0,
  };
}

export function addBuckets(target: FinanceBucket, add: FinanceBucket): void {
  target.units += add.units;
  target.orders += add.orders;
  target.gross += add.gross;
  target.promos += add.promos;
  target.refunds += add.refunds;
  target.refundUnits += add.refundUnits;
  target.referralFees += add.referralFees;
  target.fbaFees += add.fbaFees;
  target.otherFees += add.otherFees;
}

function amazonFinanceConfigured(): boolean {
  return Boolean(
    process.env.AMAZON_LWA_CLIENT_ID &&
      process.env.AMAZON_LWA_CLIENT_SECRET &&
      process.env.AMAZON_REFRESH_TOKEN
  );
}

async function lwaAccessToken(): Promise<string> {
  const res = await fetch("https://api.amazon.com/auth/o2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: process.env.AMAZON_REFRESH_TOKEN!,
      client_id: process.env.AMAZON_LWA_CLIENT_ID!,
      client_secret: process.env.AMAZON_LWA_CLIENT_SECRET!,
    }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Amazon login ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).access_token;
}

type Money = { CurrencyAmount?: number; CurrencyCode?: string } | undefined;
const amt = (m: Money) => m?.CurrencyAmount ?? 0;

// Vancouver day key for an event timestamp.
function dayKeyOf(iso: string | undefined): string | null {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Vancouver" }).format(
      new Date(iso)
    );
  } catch {
    return null;
  }
}

function isTaxCharge(type: string | undefined): boolean {
  return !!type && type.toLowerCase().includes("tax");
}

/* eslint-disable @typescript-eslint/no-explicit-any */
// Walks the Finances API event lists into per-day/per-SKU buckets. The API
// shapes here follow the official /finances/v0/financialEvents payload.
function aggregateEvents(
  events: any,
  bucketFor: (dayKey: string, sku: string | null) => FinanceBucket[]
) {
  for (const shipment of events?.ShipmentEventList ?? []) {
    const key = dayKeyOf(shipment.PostedDate);
    if (!key) continue;
    const orderBuckets = bucketFor(key, null);
    for (const b of orderBuckets) b.orders += 1;
    for (const item of shipment.ShipmentItemList ?? []) {
      const sku = item.SellerSKU ?? null;
      const buckets = bucketFor(key, sku);
      for (const b of buckets) b.units += item.QuantityShipped ?? 0;
      for (const charge of item.ItemChargeList ?? []) {
        if (isTaxCharge(charge.ChargeType)) continue;
        for (const b of buckets) b.gross += amt(charge.ChargeAmount);
      }
      for (const promo of item.PromotionList ?? []) {
        if (isTaxCharge(promo.PromotionType)) continue;
        for (const b of buckets) b.promos += amt(promo.PromotionAmount);
      }
      for (const fee of item.ItemFeeList ?? []) {
        const type = (fee.FeeType ?? "").toLowerCase();
        const value = amt(fee.FeeAmount);
        for (const b of buckets) {
          if (type.includes("commission") || type.includes("referral")) b.referralFees += value;
          else if (type.includes("fba")) b.fbaFees += value;
          else b.otherFees += value;
        }
      }
    }
  }

  for (const refund of events?.RefundEventList ?? []) {
    const key = dayKeyOf(refund.PostedDate);
    if (!key) continue;
    for (const item of refund.ShipmentItemAdjustmentList ?? []) {
      const sku = item.SellerSKU ?? null;
      const buckets = bucketFor(key, sku);
      for (const b of buckets) b.refundUnits += item.QuantityShipped ?? 0;
      for (const charge of item.ItemChargeAdjustmentList ?? []) {
        if (isTaxCharge(charge.ChargeType)) continue;
        for (const b of buckets) b.refunds += amt(charge.ChargeAmount);
      }
      for (const promo of item.PromotionAdjustmentList ?? []) {
        if (isTaxCharge(promo.PromotionType)) continue;
        for (const b of buckets) b.promos += amt(promo.PromotionAmount);
      }
      // Fee adjustments: Amazon returns part of the referral fee, and charges
      // a refund-administration fee — both land in the fee lines.
      for (const fee of item.ItemFeeAdjustmentList ?? []) {
        const type = (fee.FeeType ?? "").toLowerCase();
        const value = amt(fee.FeeAmount);
        for (const b of buckets) {
          if (type.includes("commission") || type.includes("referral")) b.referralFees += value;
          else if (type.includes("fba")) b.fbaFees += value;
          else b.otherFees += value;
        }
      }
    }
  }

  // Account-level service fees (subscriptions, storage, etc.) — no SKU.
  for (const service of events?.ServiceFeeEventList ?? []) {
    const key = dayKeyOf(service.PostedDate);
    if (!key) continue;
    const buckets = bucketFor(key, null);
    for (const fee of service.FeeList ?? []) {
      for (const b of buckets) b.otherFees += amt(fee.FeeAmount);
    }
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// Fetches and aggregates all financial events posted in [start, end).
async function fetchFinanceWindow(
  startIso: string,
  endIso: string
): Promise<Map<string, FinanceDay>> {
  const token = await lwaAccessToken();
  const days = new Map<string, FinanceDay>();

  const bucketFor = (dayKey: string, sku: string | null): FinanceBucket[] => {
    let day = days.get(dayKey);
    if (!day) {
      day = { totals: emptyBucket(), bySku: {} };
      days.set(dayKey, day);
    }
    if (sku === null) return [day.totals];
    if (!day.bySku[sku]) day.bySku[sku] = emptyBucket();
    return [day.totals, day.bySku[sku]];
  };

  // Amazon allows 0.5 req/s with a burst of 30 here, so a long backfill
  // exhausts the burst partway through. When that happens, wait out the
  // token bucket and retry the same page instead of failing the sync.
  let nextToken: string | null = null;
  let rateLimitWaits = 0;
  for (let page = 0; page < 60; page++) {
    const params = new URLSearchParams({ MaxResultsPerPage: "100" });
    if (nextToken) params.set("NextToken", nextToken);
    else {
      params.set("PostedAfter", startIso);
      params.set("PostedBefore", endIso);
    }
    const res: Response = await fetch(
      `https://sellingpartnerapi-na.amazon.com/finances/v0/financialEvents?${params}`,
      { headers: { "x-amz-access-token": token }, cache: "no-store" }
    );
    if (res.status === 429 && rateLimitWaits < 14) {
      rateLimitWaits++;
      page--;
      await new Promise((r) => setTimeout(r, 2500));
      continue;
    }
    if (!res.ok) throw new Error(`Amazon ${res.status}: ${(await res.text()).slice(0, 250)}`);
    const json = await res.json();
    aggregateEvents(json?.payload?.FinancialEvents, bucketFor);
    nextToken = json?.payload?.NextToken ?? null;
    if (!nextToken) break;
    await new Promise((r) => setTimeout(r, 150));
  }

  // Round everything to cents.
  for (const day of days.values()) {
    const round = (b: FinanceBucket) => {
      b.gross = Math.round(b.gross * 100) / 100;
      b.promos = Math.round(b.promos * 100) / 100;
      b.refunds = Math.round(b.refunds * 100) / 100;
      b.referralFees = Math.round(b.referralFees * 100) / 100;
      b.fbaFees = Math.round(b.fbaFees * 100) / 100;
      b.otherFees = Math.round(b.otherFees * 100) / 100;
    };
    round(day.totals);
    Object.values(day.bySku).forEach(round);
  }
  return days;
}

// SKU -> ASIN/title from FBA inventory, plus a product image: Catalog Items
// first, Amazon's legacy by-ASIN image host as fallback. Runs at most daily.
export async function syncAmazonProducts(organizationId: string): Promise<void> {
  if (!amazonFinanceConfigured() || !process.env.AMAZON_MARKETPLACE_ID) return;
  const admin = createAdminClient();

  const { data: existing } = await admin
    .from("amazon_products")
    .select("sku, updated_at")
    .eq("organization_id", organizationId)
    .order("updated_at", { ascending: false })
    .limit(1);
  const latest = (existing ?? [])[0];
  if (latest && Date.now() - Date.parse(latest.updated_at) < PRODUCTS_STALE_MS) return;

  const token = await lwaAccessToken();
  const marketplace = process.env.AMAZON_MARKETPLACE_ID;

  const params = new URLSearchParams({
    granularityType: "Marketplace",
    granularityId: marketplace,
    marketplaceIds: marketplace,
    details: "true",
  });
  const res = await fetch(
    `https://sellingpartnerapi-na.amazon.com/fba/inventory/v1/summaries?${params}`,
    { headers: { "x-amz-access-token": token }, cache: "no-store" }
  );
  if (!res.ok) throw new Error(`Amazon inventory ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = await res.json();
  const summaries: {
    sellerSku?: string;
    asin?: string;
    productName?: string;
    totalQuantity?: number;
  }[] = json?.payload?.inventorySummaries ?? [];

  // Never blank out a value we already have (catalog image fetches are flaky).
  const { data: existingRows } = await admin
    .from("amazon_products")
    .select("sku, image_url")
    .eq("organization_id", organizationId);
  const existingImages = new Map(
    (existingRows ?? []).map((r) => [r.sku as string, r.image_url as string | null])
  );

  const now = new Date().toISOString();
  for (const item of summaries) {
    const sku = item.sellerSku?.trim();
    if (!sku) continue;
    let imageUrl: string | null = null;
    if (item.asin) {
      try {
        const cat = await fetch(
          `https://sellingpartnerapi-na.amazon.com/catalog/2022-04-01/items/${item.asin}?marketplaceIds=${marketplace}&includedData=images`,
          { headers: { "x-amz-access-token": token }, cache: "no-store" }
        );
        if (cat.ok) {
          const catJson = await cat.json();
          const imageList = catJson?.images?.[0]?.images ?? [];
          const main =
            imageList.find((i: { variant?: string }) => i.variant === "MAIN") ?? imageList[0];
          imageUrl = main?.link ?? null;
        }
      } catch {
        // image stays null
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    await admin.from("amazon_products").upsert(
      {
        organization_id: organizationId,
        sku: sku.toUpperCase(),
        asin: item.asin ?? null,
        title: item.productName ?? null,
        image_url: imageUrl ?? existingImages.get(sku.toUpperCase()) ?? null,
        fba_stock: item.totalQuantity ?? null,
        updated_at: now,
      },
      { onConflict: "organization_id,sku" }
    );
  }
}

// Ordered sales (order-date basis) via the Sales API — one account-level
// call plus one per SKU, each returning the whole window day by day.
async function fetchOrderedWindow(
  token: string,
  skus: string[],
  startIso: string,
  endIso: string
): Promise<Map<string, { totals: OrderedBucket; bySku: Record<string, OrderedBucket> }>> {
  const marketplace = process.env.AMAZON_MARKETPLACE_ID!;
  const days = new Map<string, { totals: OrderedBucket; bySku: Record<string, OrderedBucket> }>();

  const getMetrics = async (sku: string | null) => {
    const params = new URLSearchParams({
      marketplaceIds: marketplace,
      interval: `${startIso}--${endIso}`,
      granularity: "Day",
      granularityTimeZone: "America/Vancouver",
    });
    if (sku) params.set("sku", sku);
    let res = await fetch(
      `https://sellingpartnerapi-na.amazon.com/sales/v1/orderMetrics?${params}`,
      { headers: { "x-amz-access-token": token }, cache: "no-store" }
    );
    if (res.status === 429) {
      // Rate limited — wait out the token bucket and retry once.
      await new Promise((r) => setTimeout(r, 2500));
      res = await fetch(
        `https://sellingpartnerapi-na.amazon.com/sales/v1/orderMetrics?${params}`,
        { headers: { "x-amz-access-token": token }, cache: "no-store" }
      );
    }
    if (!res.ok) throw new Error(`Amazon sales ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = await res.json();
    for (const m of json?.payload ?? []) {
      const date = (m.interval ?? "").slice(0, 10);
      if (!date) continue;
      let day = days.get(date);
      if (!day) {
        day = { totals: { sales: 0, units: 0, orders: 0 }, bySku: {} };
        days.set(date, day);
      }
      const bucket: OrderedBucket = {
        sales: Math.round(Number(m.totalSales?.amount ?? 0) * 100) / 100,
        units: m.unitCount ?? 0,
        orders: m.orderCount ?? 0,
      };
      if (sku) day.bySku[sku.toUpperCase()] = bucket;
      else day.totals = bucket;
    }
    await new Promise((r) => setTimeout(r, 250));
  };

  await getMetrics(null);
  for (const sku of skus) await getMetrics(sku);
  return days;
}

// Refresh-on-view with the usual 10-minute staleness window: first run
// backfills ~2 months, later runs re-aggregate the last 3 days (financial
// events can post a day or two after the order). Sales headline numbers are
// order-date based (Titan's basis); fees/refunds are settlement based.
// Throws on API errors.
export async function syncAmazonFinances(organizationId: string): Promise<void> {
  if (!amazonFinanceConfigured()) return;
  const admin = createAdminClient();

  try {
    await syncAmazonProducts(organizationId);
  } catch (error) {
    console.error("amazon products sync failed", error);
  }

  const { data: existing } = await admin
    .from("amazon_finance_daily")
    .select("date, updated_at, data")
    .eq("organization_id", organizationId)
    .order("date", { ascending: false });

  const today = vancouverDay(0);
  const latest = (existing ?? [])[0];
  const fresh =
    latest &&
    latest.date === today.date &&
    Date.now() - Date.parse(latest.updated_at) < SYNC_STALE_MS;
  if (fresh) return;

  const { data: productRows } = await admin
    .from("amazon_products")
    .select("sku")
    .eq("organization_id", organizationId);
  const skus = (productRows ?? []).map((p) => p.sku);

  // Full backfill until the window is actually covered — also upgrades
  // installs synced on the old 30-day window, and self-heals installs that
  // synced before per-SKU ordered data (or the products table) existed.
  const latestDay = latest?.data as unknown as FinanceDay | undefined;
  const missingOrdered =
    skus.length > 0 && Object.keys(latestDay?.ordered?.bySku ?? {}).length === 0;
  const windowDays =
    (existing ?? []).length < AMAZON_FINANCE_BACKFILL_DAYS - 5 || missingOrdered
      ? AMAZON_FINANCE_BACKFILL_DAYS
      : REFRESH_WINDOW_DAYS;
  const start = vancouverDay(windowDays - 1).start;
  // PostedBefore must be at least 2 minutes before now.
  const end = new Date(Date.now() - 3 * 60 * 1000).toISOString();

  const token = await lwaAccessToken();

  const [days, ordered] = await Promise.all([
    fetchFinanceWindow(start, end),
    process.env.AMAZON_MARKETPLACE_ID
      ? fetchOrderedWindow(token, skus, start, end)
      : Promise.resolve(new Map<string, { totals: OrderedBucket; bySku: Record<string, OrderedBucket> }>()),
  ]);

  // Upsert every day in the window — including zero days, so a quiet day
  // reads as "synced, nothing sold" rather than "missing".
  const now = new Date().toISOString();
  for (let i = 0; i < windowDays; i++) {
    const day = vancouverDay(i);
    const finance = days.get(day.date) ?? { totals: emptyBucket(), bySku: {} };
    const data: FinanceDay = {
      ...finance,
      ordered:
        ordered.get(day.date) ?? { totals: { sales: 0, units: 0, orders: 0 }, bySku: {} },
    };
    await admin.from("amazon_finance_daily").upsert(
      {
        organization_id: organizationId,
        date: day.date,
        data: data as unknown as Record<string, unknown>,
        updated_at: now,
      },
      { onConflict: "organization_id,date" }
    );
  }
}

export async function getFinanceRows(
  organizationId: string
): Promise<{ date: string; day: FinanceDay; updated_at: string }[]> {
  const admin = createAdminClient();
  const since = vancouverDay(AMAZON_FINANCE_BACKFILL_DAYS).date;
  const { data } = await admin
    .from("amazon_finance_daily")
    .select("*")
    .eq("organization_id", organizationId)
    .gte("date", since)
    .order("date", { ascending: false });
  return ((data ?? []) as AmazonFinanceDaily[]).map((row) => ({
    date: row.date,
    day: row.data as unknown as FinanceDay,
    updated_at: row.updated_at,
  }));
}

export function financesConfigured(): boolean {
  return amazonFinanceConfigured();
}

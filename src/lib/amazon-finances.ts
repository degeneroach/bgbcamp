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

export interface FinanceDay {
  totals: FinanceBucket;
  bySku: Record<string, FinanceBucket>;
}

export const AMAZON_FINANCE_BACKFILL_DAYS = 30;
const SYNC_STALE_MS = 10 * 60 * 1000;
const REFRESH_WINDOW_DAYS = 3; // re-aggregate recent days (events post late)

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

  let nextToken: string | null = null;
  for (let page = 0; page < 40; page++) {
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

// Refresh-on-view with the usual 10-minute staleness window: first run
// backfills 30 days, later runs re-aggregate the last 3 (financial events
// can post a day or two after the order). Throws on API errors.
export async function syncAmazonFinances(organizationId: string): Promise<void> {
  if (!amazonFinanceConfigured()) return;
  const admin = createAdminClient();

  const { data: existing } = await admin
    .from("amazon_finance_daily")
    .select("date, updated_at")
    .eq("organization_id", organizationId)
    .order("date", { ascending: false })
    .limit(1);

  const today = vancouverDay(0);
  const latest = (existing ?? [])[0];
  const fresh =
    latest &&
    latest.date === today.date &&
    Date.now() - Date.parse(latest.updated_at) < SYNC_STALE_MS;
  if (fresh) return;

  const windowDays = (existing ?? []).length === 0
    ? AMAZON_FINANCE_BACKFILL_DAYS
    : REFRESH_WINDOW_DAYS;
  const start = vancouverDay(windowDays - 1).start;
  // PostedBefore must be at least 2 minutes before now.
  const end = new Date(Date.now() - 3 * 60 * 1000).toISOString();

  const days = await fetchFinanceWindow(start, end);

  // Upsert every day in the window — including zero days, so a quiet day
  // reads as "synced, nothing sold" rather than "missing".
  const now = new Date().toISOString();
  for (let i = 0; i < windowDays; i++) {
    const day = vancouverDay(i);
    const data = days.get(day.date) ?? { totals: emptyBucket(), bySku: {} };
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
  const since = vancouverDay(60).date;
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

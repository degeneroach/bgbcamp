import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { RevenueDaily } from "@/types/database";

// Revenue sources shown on the Tools → Revenue dashboard. Shopify NONNA is
// live; Amazon waits on SP-API developer approval.
export const SHOPIFY_NONNA_SOURCE = "shopify_nonna";
export const AMAZON_NONNA_SOURCE = "amazon_nonna";

const TIMEZONE = "America/Vancouver";
const SYNC_STALE_MS = 10 * 60 * 1000; // live-refresh today at most every 10 min
// A full year, so the Revenue charts can show 30 days / quarter / year.
export const REVENUE_BACKFILL_DAYS = 365;
const BACKFILL_DAYS = REVENUE_BACKFILL_DAYS;

export interface ShopifyAuth {
  domain: string;
  token: string;
}

// Shopify credentials: env vars win (manual token), otherwise the OAuth
// connection stored by /api/shopify/callback.
export async function getShopifyAuth(organizationId: string): Promise<ShopifyAuth | null> {
  if (process.env.SHOPIFY_NONNA_DOMAIN && process.env.SHOPIFY_NONNA_ADMIN_TOKEN) {
    return {
      domain: process.env.SHOPIFY_NONNA_DOMAIN,
      token: process.env.SHOPIFY_NONNA_ADMIN_TOKEN,
    };
  }
  const admin = createAdminClient();
  const { data } = await admin
    .from("shopify_connections")
    .select("shop_domain, access_token")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!data) return null;
  return { domain: data.shop_domain, token: data.access_token };
}

export function amazonNonnaConfigured(): boolean {
  return Boolean(
    process.env.AMAZON_LWA_CLIENT_ID &&
      process.env.AMAZON_LWA_CLIENT_SECRET &&
      process.env.AMAZON_REFRESH_TOKEN &&
      process.env.AMAZON_MARKETPLACE_ID
  );
}

// "YYYY-MM-DD" for a date as seen from Vancouver, plus that calendar day's
// start/end instants in offset format (local time + UTC offset). Also used
// by the Amazon finances sync.
export function vancouverDay(daysAgo: number): { date: string; start: string; end: string } {
  const now = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(now);
  const offsetPart = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    timeZoneName: "shortOffset",
  })
    .formatToParts(now)
    .find((p) => p.type === "timeZoneName")?.value; // e.g. "GMT-7"
  const m = offsetPart?.match(/GMT([+-]\d+)(?::(\d+))?/);
  const hours = m ? parseInt(m[1], 10) : -8;
  const offset = `${hours < 0 ? "-" : "+"}${String(Math.abs(hours)).padStart(2, "0")}:${m?.[2] ?? "00"}`;
  const next = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(
    new Date(now.getTime() + 24 * 60 * 60 * 1000)
  );
  return {
    date: ymd,
    start: `${ymd}T00:00:00${offset}`,
    end: `${next}T00:00:00${offset}`,
  };
}

interface DayTotal {
  revenue: number;
  orders: number;
  currency: string;
}

// Fetches all real (non-test, non-cancelled) orders in a created_at window
// via the Admin GraphQL API and buckets them per Vancouver day. Totals are
// what customers paid, incl. tax and shipping, minus refunds Shopify has
// already applied to the order total.
async function fetchShopifyWindow(
  auth: ShopifyAuth,
  startIso: string,
  endIso: string
): Promise<Map<string, DayTotal>> {
  const { domain, token } = auth;
  const query = `created_at:>='${startIso}' AND created_at:<'${endIso}'`;
  const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE });
  const days = new Map<string, DayTotal>();
  let after: string | null = null;

  let throttleWaits = 0;
  for (let page = 0; page < 80; page++) {
    const res: Response = await fetch(`https://${domain}/admin/api/2025-07/graphql.json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": token,
      },
      body: JSON.stringify({
        query: `
          query WindowOrders($q: String!, $after: String) {
            orders(first: 250, query: $q, after: $after) {
              pageInfo { hasNextPage endCursor }
              nodes {
                test
                cancelledAt
                createdAt
                currentTotalPriceSet { shopMoney { amount currencyCode } }
              }
            }
          }`,
        variables: { q: query, after },
      }),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Shopify ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = await res.json();
    if (json.errors?.length) {
      // Cost-based throttling: wait for the bucket to refill, retry the page.
      const throttled = json.errors.some(
        (e: { extensions?: { code?: string } }) => e.extensions?.code === "THROTTLED"
      );
      if (throttled && throttleWaits < 12) {
        throttleWaits += 1;
        page -= 1;
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      throw new Error(`Shopify: ${JSON.stringify(json.errors).slice(0, 200)}`);
    }

    const conn = json.data.orders;
    for (const node of conn.nodes) {
      if (node.test || node.cancelledAt || !node.createdAt) continue;
      const money = node.currentTotalPriceSet?.shopMoney;
      if (!money) continue;
      const date = dayOf.format(new Date(node.createdAt));
      const day = days.get(date) ?? { revenue: 0, orders: 0, currency: "CAD" };
      day.revenue += parseFloat(money.amount);
      day.orders += 1;
      day.currency = money.currencyCode ?? day.currency;
      days.set(date, day);
    }
    if (!conn.pageInfo.hasNextPage) break;
    after = conn.pageInfo.endCursor;
    await new Promise((r) => setTimeout(r, 120));
  }

  for (const day of days.values()) {
    day.revenue = Math.round(day.revenue * 100) / 100;
  }
  return days;
}

// Writes one fetched window of days [fromOffset..toOffset] (days ago) in a
// single batched upsert.
async function upsertShopifyDays(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  days: Map<string, DayTotal>,
  fromOffset: number,
  toOffset: number
): Promise<void> {
  const defaultCurrency = days.values().next().value?.currency ?? "CAD";
  const now = new Date().toISOString();
  const rows = [];
  for (let i = fromOffset; i <= toOffset; i++) {
    const day = vancouverDay(i);
    const total = days.get(day.date) ?? { revenue: 0, orders: 0, currency: defaultCurrency };
    rows.push({
      organization_id: organizationId,
      date: day.date,
      source: SHOPIFY_NONNA_SOURCE,
      revenue: total.revenue,
      orders: total.orders,
      currency: total.currency,
      updated_at: now,
    });
  }
  const { error } = await admin
    .from("revenue_daily")
    .upsert(rows, { onConflict: "organization_id,date,source" });
  if (error) throw new Error(`Could not store Shopify days: ${error.message}`);
}

// Refreshes the last few days on view (late-evening orders get their final
// number). History extends backwards incrementally — Shopify's cost-based
// throttling makes a year in one request too slow for a page load, so each
// view adds up to ~90 more days within a time budget until the full year
// is stored. Throws on Shopify errors — callers decide how loudly to
// surface that.
export async function syncShopifyNonna(organizationId: string): Promise<void> {
  const auth = await getShopifyAuth(organizationId);
  if (!auth) return;
  const admin = createAdminClient();

  const { data: existing } = await admin
    .from("revenue_daily")
    .select("date, updated_at")
    .eq("organization_id", organizationId)
    .eq("source", SHOPIFY_NONNA_SOURCE)
    .order("date", { ascending: false })
    .range(0, 999);

  const today = vancouverDay(0);
  const todayRow = (existing ?? []).find((r) => r.date === today.date);
  const fresh = todayRow && Date.now() - Date.parse(todayRow.updated_at) < SYNC_STALE_MS;

  if (!fresh) {
    const days = await fetchShopifyWindow(auth, vancouverDay(2).start, today.end);
    await upsertShopifyDays(admin, organizationId, days, 0, 2);
  }

  // Extend history backwards in ~45-day chunks until the year is covered,
  // spending at most ~30s per page view.
  const oldest = (existing ?? [])[(existing ?? []).length - 1]?.date;
  const targetOldest = vancouverDay(BACKFILL_DAYS - 1).date;
  if (!oldest || oldest <= targetOldest) return;

  const msPerDay = 24 * 60 * 60 * 1000;
  let cursorOffset = Math.round(
    (Date.parse(`${today.date}T12:00:00Z`) - Date.parse(`${oldest}T12:00:00Z`)) / msPerDay
  );
  const budgetEnd = Date.now() + 30_000;
  while (cursorOffset < BACKFILL_DAYS - 1 && Date.now() < budgetEnd) {
    const chunkOldest = Math.min(cursorOffset + 45, BACKFILL_DAYS - 1);
    const start = vancouverDay(chunkOldest).start;
    const end = vancouverDay(cursorOffset + 1).end;
    const days = await fetchShopifyWindow(auth, start, end);
    await upsertShopifyDays(admin, organizationId, days, cursorOffset + 1, chunkOldest);
    cursorOffset = chunkOldest;
  }
}

// Login-with-Amazon token exchange — SP-API needs only this (no AWS SigV4
// since late 2023).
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

// One Sales API getOrderMetrics call returns per-day totals for the whole
// window — ordered product sales (excl. tax) and order counts.
export async function syncAmazonNonna(organizationId: string): Promise<void> {
  if (!amazonNonnaConfigured()) return;
  const admin = createAdminClient();

  const { data: existing } = await admin
    .from("revenue_daily")
    .select("date, updated_at")
    .eq("organization_id", organizationId)
    .eq("source", AMAZON_NONNA_SOURCE)
    .order("date", { ascending: false })
    .range(0, 999);

  const today = vancouverDay(0);
  const todayRow = (existing ?? []).find((r) => r.date === today.date);
  const fresh = todayRow && Date.now() - Date.parse(todayRow.updated_at) < SYNC_STALE_MS;
  if (fresh) return;

  const windowDays =
    (existing ?? []).length < BACKFILL_DAYS - 10 ? BACKFILL_DAYS : 2;
  const token = await lwaAccessToken();

  // The Sales API window goes in ~120-day chunks to stay well inside its
  // interval limits.
  const metrics: {
    interval: string;
    orderCount: number;
    totalSales: { amount: string | number; currencyCode: string };
  }[] = [];
  for (let offset = windowDays - 1; offset >= 0; offset -= 120) {
    const chunkStart = vancouverDay(offset).start;
    const chunkEnd = offset >= 120 ? vancouverDay(offset - 119).end : today.end;
    const params = new URLSearchParams({
      marketplaceIds: process.env.AMAZON_MARKETPLACE_ID!,
      interval: `${chunkStart}--${chunkEnd}`,
      granularity: "Day",
      granularityTimeZone: TIMEZONE,
    });
    const res = await fetch(
      `https://sellingpartnerapi-na.amazon.com/sales/v1/orderMetrics?${params}`,
      { headers: { "x-amz-access-token": token }, cache: "no-store" }
    );
    if (!res.ok) throw new Error(`Amazon ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = await res.json();
    metrics.push(...(json.payload ?? []));
    await new Promise((r) => setTimeout(r, 300));
  }

  for (const m of metrics) {
    const date = m.interval.slice(0, 10);
    await admin.from("revenue_daily").upsert(
      {
        organization_id: organizationId,
        date,
        source: AMAZON_NONNA_SOURCE,
        revenue: Math.round(Number(m.totalSales?.amount ?? 0) * 100) / 100,
        orders: m.orderCount ?? 0,
        currency: m.totalSales?.currencyCode ?? "CAD",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,date,source" }
    );
  }
}

export async function getRevenueRows(organizationId: string): Promise<RevenueDaily[]> {
  const admin = createAdminClient();
  const since = vancouverDay(BACKFILL_DAYS - 1).date;
  const { data } = await admin
    .from("revenue_daily")
    .select("*")
    .eq("organization_id", organizationId)
    .gte("date", since)
    .order("date", { ascending: false });
  return (data ?? []) as RevenueDaily[];
}

export function todayVancouver(): string {
  return vancouverDay(0).date;
}

export function yesterdayVancouver(): string {
  return vancouverDay(1).date;
}

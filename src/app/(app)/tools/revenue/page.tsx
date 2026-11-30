import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/lib/current-user";
import {
  AMAZON_NONNA_SOURCE,
  SHOPIFY_NONNA_SOURCE,
  amazonNonnaConfigured,
  getRevenueRows,
  getShopifyAuth,
  syncAmazonNonna,
  syncShopifyNonna,
  todayVancouver,
  yesterdayVancouver,
} from "@/lib/revenue";
import { RevenueRefresh } from "@/components/revenue-refresh";
import { FALLBACK_RATES, convertCurrency, type FxRates } from "@/lib/currency";
import { Card } from "@/components/ui/card";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ShoppingBag, Package, TrendingUp, TrendingDown } from "lucide-react";
import type { RevenueDaily } from "@/types/database";

export const metadata = {
  title: "Revenue · BGBCamp",
};

function money(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency,
    maximumFractionDigits: amount >= 1000 ? 0 : 2,
  }).format(amount);
}

const CHANNELS = [
  { key: "all", label: "All channels" },
  { key: "shopify", label: "Shopify" },
  { key: "amazon", label: "Amazon" },
] as const;

const DISPLAY_CURRENCIES = ["Native", "USD", "CAD"] as const;

export default async function RevenuePage({
  searchParams,
}: {
  searchParams: Promise<{ channel?: string; cur?: string }>;
}) {
  const { channel, cur } = await searchParams;
  const { role, organization } = await requireCurrentUser();
  if (role !== "owner" && role !== "admin") notFound();
  const activeChannel = CHANNELS.find((c) => c.key === channel)?.key ?? "all";
  const displayCur = DISPLAY_CURRENCIES.includes(cur as (typeof DISPLAY_CURRENCIES)[number])
    ? (cur as (typeof DISPLAY_CURRENCIES)[number])
    : "Native";

  // Live ECB rates for the USD/CAD view toggle.
  let rates: FxRates = FALLBACK_RATES;
  try {
    const res = await fetch("https://api.frankfurter.dev/v1/latest?base=USD&symbols=CAD", {
      next: { revalidate: 43200 },
    });
    if (res.ok) {
      const json = await res.json();
      if (json?.rates) rates = { USD: 1, ...json.rates };
    }
  } catch {
    // fallbacks stand
  }

  // Each source syncs (and fails) independently, so one bad API never
  // blanks the other's numbers.
  const syncErrors: string[] = [];
  const [shopSync, amazonSync] = await Promise.allSettled([
    syncShopifyNonna(organization.id),
    syncAmazonNonna(organization.id),
  ]);
  if (shopSync.status === "rejected")
    syncErrors.push(`Shopify: ${shopSync.reason instanceof Error ? shopSync.reason.message : "sync failed"}`);
  if (amazonSync.status === "rejected")
    syncErrors.push(`Amazon: ${amazonSync.reason instanceof Error ? amazonSync.reason.message : "sync failed"}`);

  const [rows, shopifyAuth] = await Promise.all([
    getRevenueRows(organization.id),
    getShopifyAuth(organization.id),
  ]);
  const shopRows = rows.filter((r) => r.source === SHOPIFY_NONNA_SOURCE);
  const amazonRows = rows.filter((r) => r.source === AMAZON_NONNA_SOURCE);

  const today = todayVancouver();
  const yesterday = yesterdayVancouver();
  const shopToday = shopRows.find((r) => r.date === today);
  const shopYesterday = shopRows.find((r) => r.date === yesterday);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Revenue</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            NONNA sales, straight from the source. Admin eyes only.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {shopToday && (
            <span className="text-xs text-muted-foreground">
              Updated {timeAgo(shopToday.updated_at)}
            </span>
          )}
          <RevenueRefresh />
        </div>
      </div>

      {syncErrors.length > 0 && (
        <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          Sync hit a snag (showing last saved numbers): {syncErrors.join(" · ")}
        </p>
      )}

      {/* Channel cycle + display currency toggle */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex w-fit overflow-hidden rounded-lg border">
          {CHANNELS.map((c) => (
            <Link
              key={c.key}
              href={`/tools/revenue?channel=${c.key}${displayCur !== "Native" ? `&cur=${displayCur}` : ""}`}
              className={cn(
                "px-3 py-1.5 text-xs font-medium transition-colors",
                activeChannel === c.key
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted"
              )}
            >
              {c.label}
            </Link>
          ))}
        </div>
        <div className="flex w-fit overflow-hidden rounded-lg border">
          {DISPLAY_CURRENCIES.map((c) => (
            <Link
              key={c}
              href={`/tools/revenue?channel=${activeChannel}${c !== "Native" ? `&cur=${c}` : ""}`}
              className={cn(
                "px-3 py-1.5 text-xs font-medium transition-colors",
                displayCur === c
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted"
              )}
            >
              {c}
            </Link>
          ))}
        </div>
        {displayCur !== "Native" && (
          <span className="text-[11px] text-muted-foreground">
            1 USD = {convertCurrency(1, "USD", "CAD", rates).toFixed(4)} CAD (ECB daily)
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {activeChannel !== "amazon" && (
          <SourceTile
            label="NONNA · Shopify"
            icon={<ShoppingBag className="h-4 w-4" />}
            configured={!!shopifyAuth || shopRows.length > 0}
            todayRow={shopToday}
            yesterdayRow={shopYesterday}
            notConfiguredHint={
              <>
                Not connected yet —{" "}
                <a
                  href="/api/shopify/install?shop=hfng2y-i0.myshopify.com"
                  className="font-medium text-primary hover:underline"
                >
                  connect the NONNA store
                </a>{" "}
                (one-click approve in Shopify).
              </>
            }
            displayCurrency={displayCur === "Native" ? null : displayCur}
            rates={rates}
          />
        )}
        {activeChannel !== "shopify" && (
          <SourceTile
            label="NONNA · Amazon"
            icon={<Package className="h-4 w-4" />}
            configured={amazonNonnaConfigured() || amazonRows.length > 0}
            todayRow={amazonRows.find((r) => r.date === today)}
            yesterdayRow={amazonRows.find((r) => r.date === yesterday)}
            notConfiguredHint="Waiting on the Amazon app keys — this tile lights up once they're in Vercel."
            displayCurrency={displayCur === "Native" ? null : displayCur}
            rates={rates}
          />
        )}
      </div>

      {activeChannel !== "amazon" && (
        <DailyChart
          rows={shopRows}
          label="Shopify"
          displayCurrency={displayCur === "Native" ? null : displayCur}
          rates={rates}
        />
      )}
      {activeChannel !== "shopify" && amazonRows.length > 0 && (
        <DailyChart
          rows={amazonRows}
          label="Amazon"
          displayCurrency={displayCur === "Native" ? null : displayCur}
          rates={rates}
        />
      )}
    </div>
  );
}

function SourceTile({
  label,
  icon,
  configured,
  todayRow,
  yesterdayRow,
  notConfiguredHint,
  displayCurrency,
  rates,
}: {
  label: string;
  icon: React.ReactNode;
  configured: boolean;
  todayRow: RevenueDaily | undefined;
  yesterdayRow: RevenueDaily | undefined;
  notConfiguredHint: React.ReactNode;
  displayCurrency: string | null;
  rates: FxRates;
}) {
  const nativeCurrency = todayRow?.currency ?? yesterdayRow?.currency ?? "CAD";
  const currency = displayCurrency ?? nativeCurrency;
  const conv = (v: number) =>
    displayCurrency ? convertCurrency(v, nativeCurrency, displayCurrency, rates) : v;
  const revenue = conv(todayRow?.revenue ?? 0);
  const prev = conv(yesterdayRow?.revenue ?? 0);
  const delta = prev > 0 ? ((revenue - prev) / prev) * 100 : null;
  const up = delta !== null && delta >= 0;

  return (
    <Card className="gap-3 p-4">
      <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
        {icon}
        {label}
        {!configured && (
          <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Not connected
          </span>
        )}
      </div>
      {configured ? (
        <>
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-semibold tabular-nums tracking-tight">
              {money(revenue, currency)}
            </span>
            <span className="text-sm text-muted-foreground">today</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span>
              {todayRow?.orders ?? 0} {todayRow?.orders === 1 ? "order" : "orders"}
            </span>
            <span>Yesterday: {money(prev, currency)}</span>
            {delta !== null && (
              <span
                className={cn(
                  "flex items-center gap-1 font-medium",
                  up ? "text-success" : "text-destructive"
                )}
              >
                {up ? (
                  <TrendingUp className="h-3.5 w-3.5" />
                ) : (
                  <TrendingDown className="h-3.5 w-3.5" />
                )}
                {Math.abs(delta).toFixed(0)}%
              </span>
            )}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{notConfiguredHint}</p>
      )}
    </Card>
  );
}

// Last-14-days bar strip. Totals include tax & shipping, minus refunds
// already applied to orders.
function DailyChart({
  rows,
  label = "Shopify",
  displayCurrency,
  rates,
}: {
  rows: RevenueDaily[];
  label?: string;
  displayCurrency: string | null;
  rates: FxRates;
}) {
  const raw = [...rows].sort((a, b) => a.date.localeCompare(b.date)).slice(-14);
  if (raw.length === 0) return null;

  const days = raw.map((d) => ({
    ...d,
    revenue: displayCurrency
      ? convertCurrency(d.revenue, d.currency, displayCurrency, rates)
      : d.revenue,
  }));
  const currency = displayCurrency ?? raw[raw.length - 1].currency;
  const max = Math.max(...days.map((d) => d.revenue), 1);
  const total = days.reduce((sum, d) => sum + d.revenue, 0);

  return (
    <Card className="gap-3 p-4">
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-medium text-muted-foreground">
          {label} · last {days.length} days
        </span>
        <span className="text-sm font-medium tabular-nums">{money(total, currency)}</span>
      </div>
      <div className="flex h-28 items-end gap-1.5">
        {days.map((d) => (
          <div
            key={d.date}
            className="group flex min-w-0 flex-1 flex-col items-center gap-1 self-stretch justify-end"
            title={`${d.date}: ${money(d.revenue, currency)} · ${d.orders} orders`}
          >
            <div
              className="w-full rounded-t-sm bg-primary/70 transition-colors group-hover:bg-primary"
              style={{ height: `${Math.max(3, (d.revenue / max) * 100)}%` }}
            />
            <span className="text-[9px] tabular-nums text-muted-foreground/60">
              {d.date.slice(8)}
            </span>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground/70">
        Totals are what customers paid (incl. tax &amp; shipping), excluding test and
        cancelled orders. Days roll over at midnight Pacific.
      </p>
    </Card>
  );
}

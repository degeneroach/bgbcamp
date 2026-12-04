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
import { RevenueDateRange } from "@/components/revenue-date-range";
import { FALLBACK_RATES, convertCurrency, type FxRates } from "@/lib/currency";
import { Card } from "@/components/ui/card";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ShoppingBag, Package, TrendingUp, TrendingDown } from "lucide-react";
import type { RevenueDaily } from "@/types/database";

export const metadata = {
  title: "Revenue · BGBCamp",
};

// First sync after this release backfills a year of orders per channel.
export const maxDuration = 60;

// Always shows which currency it is: "$1,498 CAD", "$1,809 USD".
function money(amount: number, currency: string): string {
  const formatted = new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: amount >= 1000 ? 0 : 2,
  }).format(amount);
  return `${formatted} ${currency}`;
}

// Compact axis label: "$16k", "$750".
function moneyCompact(amount: number): string {
  if (amount >= 1000) {
    const k = amount / 1000;
    return `$${k >= 10 ? Math.round(k) : k.toFixed(1)}k`;
  }
  return `$${Math.round(amount)}`;
}

// Rounds up to a friendly axis maximum (1/2/2.5/5 × 10^n).
function niceCeil(value: number): number {
  if (value <= 0) return 100;
  const pow = Math.pow(10, Math.floor(Math.log10(value)));
  const n = value / pow;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return nice * pow;
}

function dateLabel(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
  });
}

const CHANNELS = [
  { key: "all", label: "All channels" },
  { key: "shopify", label: "Shopify" },
  { key: "amazon", label: "Amazon" },
] as const;

const DISPLAY_CURRENCIES = ["Native", "USD", "CAD"] as const;

const RANGES = [
  { key: "14", label: "14 days", days: 14 },
  { key: "30", label: "30 days", days: 30 },
  { key: "mtd", label: "MTD", days: null },
  { key: "90", label: "Quarter", days: 90 },
  { key: "ytd", label: "YTD", days: null },
  { key: "365", label: "Year", days: 365 },
] as const;

export interface ChartRange {
  /** First day shown, inclusive (YYYY-MM-DD). */
  start: string;
  /** Last day shown, inclusive (YYYY-MM-DD). */
  end: string;
  /** Span length in days — drives day/week/month bucketing. */
  days: number;
  /** Chart title suffix, e.g. "month to date". */
  title: string;
}

// MTD/YTD spans depend on today's date (Vancouver), so the range is
// resolved per request rather than stored on the RANGES entry.
function resolveRange(key: string, days: number | null, today: string): ChartRange {
  if (key === "mtd") {
    return {
      start: `${today.slice(0, 7)}-01`,
      end: today,
      days: Number(today.slice(8, 10)),
      title: "month to date",
    };
  }
  if (key === "ytd") {
    const jan1 = Date.UTC(Number(today.slice(0, 4)), 0, 1);
    const now = Date.UTC(
      Number(today.slice(0, 4)),
      Number(today.slice(5, 7)) - 1,
      Number(today.slice(8, 10))
    );
    return {
      start: `${today.slice(0, 4)}-01-01`,
      end: today,
      days: Math.round((now - jan1) / 86400000) + 1,
      title: "year to date",
    };
  }
  const span = days ?? 14;
  const start = new Date(`${today}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (span - 1));
  return {
    start: start.toISOString().slice(0, 10),
    end: today,
    days: span,
    title: span === 90 ? "last quarter" : span === 365 ? "last year" : `last ${span} days`,
  };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function customRange(from: string, to: string): ChartRange {
  const toUtc = (d: string) =>
    Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  const fmt = (d: string) =>
    new Date(`${d}T12:00:00`).toLocaleString("en-US", { month: "short", day: "numeric" });
  return {
    start: from,
    end: to,
    days: Math.round((toUtc(to) - toUtc(from)) / 86400000) + 1,
    title: `${fmt(from)} – ${fmt(to)}, ${to.slice(0, 4)}`,
  };
}

export default async function RevenuePage({
  searchParams,
}: {
  searchParams: Promise<{
    channel?: string;
    cur?: string;
    d?: string;
    range?: string;
    from?: string;
    to?: string;
  }>;
}) {
  const { channel, cur, d, range, from, to } = await searchParams;
  const { role, organization } = await requireCurrentUser();
  if (role !== "owner" && role !== "admin") notFound();
  const activeChannel = CHANNELS.find((c) => c.key === channel)?.key ?? "all";
  const displayCur = DISPLAY_CURRENCIES.includes(cur as (typeof DISPLAY_CURRENCIES)[number])
    ? (cur as (typeof DISPLAY_CURRENCIES)[number])
    : "Native";
  const selectedDay = /^\d{4}-\d{2}-\d{2}$/.test(d ?? "") ? d! : null;
  const activeRange = RANGES.find((r) => r.key === range) ?? RANGES[0];
  // A valid ?from/?to pair overrides the preset ranges.
  const isCustom = ISO_DAY.test(from ?? "") && ISO_DAY.test(to ?? "") && from! <= to!;
  const chartRange = isCustom
    ? customRange(from!, to!)
    : resolveRange(activeRange.key, activeRange.days, todayVancouver());
  // Query-string base so channel/currency/range/day selections survive
  // each other.
  const linkParams = `channel=${activeChannel}${displayCur !== "Native" ? `&cur=${displayCur}` : ""}${
    isCustom
      ? `&from=${from}&to=${to}`
      : activeRange.key !== "14"
        ? `&range=${activeRange.key}`
        : ""
  }`;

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
        <div className="flex w-fit overflow-hidden rounded-lg border">
          {RANGES.map((r) => (
            <Link
              key={r.key}
              href={`/tools/revenue?channel=${activeChannel}${displayCur !== "Native" ? `&cur=${displayCur}` : ""}${r.key !== "14" ? `&range=${r.key}` : ""}`}
              className={cn(
                "px-3 py-1.5 text-xs font-medium transition-colors",
                !isCustom && activeRange.key === r.key
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted"
              )}
            >
              {r.label}
            </Link>
          ))}
        </div>
        <RevenueDateRange
          channel={activeChannel}
          cur={displayCur !== "Native" ? displayCur : null}
          from={isCustom ? from! : null}
          to={isCustom ? to! : null}
        />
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

      {selectedDay && (
        <DayDetailCard
          day={selectedDay}
          shopRows={shopRows}
          amazonRows={amazonRows}
          displayCurrency={displayCur === "Native" ? null : displayCur}
          rates={rates}
          linkParams={linkParams}
          today={today}
        />
      )}

      {activeChannel === "all" && shopRows.length > 0 && amazonRows.length > 0 && (
        <CombinedChart
          shopRows={shopRows}
          amazonRows={amazonRows}
          displayCurrency={displayCur === "Native" ? "CAD" : displayCur}
          rates={rates}
          linkParams={linkParams}
          selectedDay={selectedDay}
          range={chartRange}
        />
      )}
      {activeChannel !== "amazon" && (
        <DailyChart
          rows={shopRows}
          label="Shopify"
          displayCurrency={displayCur === "Native" ? null : displayCur}
          rates={rates}
          linkParams={linkParams}
          selectedDay={selectedDay}
          range={chartRange}
        />
      )}
      {activeChannel !== "shopify" && amazonRows.length > 0 && (
        <DailyChart
          rows={amazonRows}
          label="Amazon"
          displayCurrency={displayCur === "Native" ? null : displayCur}
          rates={rates}
          linkParams={linkParams}
          selectedDay={selectedDay}
          range={chartRange}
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


interface ChartDay {
  date: string;
  revenue: number;
  orders: number;
}

// Last-14-days bar chart: y-axis on the right, faint gridlines across,
// hover tooltips with the currency spelled out, and clickable days.
type Granularity = "day" | "week" | "month";

function granularityFor(rangeDays: number): Granularity {
  return rangeDays <= 31 ? "day" : rangeDays <= 90 ? "week" : "month";
}

// Quarter buckets by week (Mondays), year by month — 365 daily slivers
// would be unreadable.
function bucketDays(days: ChartDay[], granularity: Granularity): ChartDay[] {
  if (granularity === "day") return days;
  const map = new Map<string, ChartDay>();
  for (const d of days) {
    let key: string;
    if (granularity === "week") {
      const dt = new Date(`${d.date}T12:00:00`);
      dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7));
      key = dt.toISOString().slice(0, 10);
    } else {
      key = `${d.date.slice(0, 7)}-01`;
    }
    const bucket = map.get(key) ?? { date: key, revenue: 0, orders: 0 };
    bucket.revenue += d.revenue;
    bucket.orders += d.orders;
    map.set(key, bucket);
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function monthLabel(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleString("en-US", { month: "short" });
}

function BarChart({
  title,
  days,
  currency,
  note,
  linkParams,
  selectedDay,
  granularity = "day",
}: {
  title: string;
  days: ChartDay[];
  currency: string;
  note?: string;
  linkParams: string;
  selectedDay: string | null;
  granularity?: Granularity;
}) {
  if (days.length === 0) return null;
  const max = niceCeil(Math.max(...days.map((d) => d.revenue), 1));
  const total = days.reduce((sum, d) => sum + d.revenue, 0);
  const clickable = granularity === "day";
  const labelStep = Math.max(1, Math.ceil(days.length / 16));
  const xLabel = (date: string) =>
    granularity === "month" ? monthLabel(date) : granularity === "week" ? dateLabel(date) : date.slice(8);
  const tooltipLabel = (date: string) =>
    granularity === "month"
      ? new Date(`${date}T12:00:00`).toLocaleString("en-US", { month: "long", year: "numeric" })
      : granularity === "week"
        ? `Week of ${dateLabel(date)}`
        : dateLabel(date);

  return (
    <Card className="gap-2 p-4">
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-medium text-muted-foreground">{title}</span>
        <span className="text-sm font-semibold tabular-nums">{money(total, currency)}</span>
      </div>
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <div className="relative h-44">
            {/* Faint gridlines all the way across */}
            {[1, 0.75, 0.5, 0.25].map((f) => (
              <div
                key={f}
                className="absolute inset-x-0 border-t border-border/40"
                style={{ bottom: `${f * 100}%` }}
                aria-hidden
              />
            ))}
            <div className="absolute inset-x-0 bottom-0 border-t border-border" aria-hidden />
            <div className="absolute inset-0 flex items-end gap-1">
              {days.map((d, i) => {
                const selected = clickable && selectedDay === d.date;
                // Tooltips on edge bars anchor to the bar's edge instead of
                // centering, so they never clip outside the chart.
                const edge = days.length > 1 ? i / (days.length - 1) : 0.5;
                const tooltipPos =
                  edge < 0.25 ? "left-0" : edge > 0.75 ? "right-0" : "left-1/2 -translate-x-1/2";
                const bar = (
                  <>
                    <div
                      className={cn(
                        "w-full rounded-t-sm transition-colors",
                        selected
                          ? "bg-primary ring-2 ring-primary/50"
                          : "bg-primary/70 group-hover:bg-primary"
                      )}
                      style={{
                        height: `${Math.max((d.revenue / max) * 100, d.revenue > 0 ? 1.5 : 0)}%`,
                      }}
                    />
                    <div
                      className={cn(
                        "pointer-events-none absolute top-1 z-10 hidden whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-[11px] shadow-md group-hover:block",
                        tooltipPos
                      )}
                    >
                      <div className="font-semibold tabular-nums">{money(d.revenue, currency)}</div>
                      <div className="text-muted-foreground">
                        {tooltipLabel(d.date)} · {d.orders} {d.orders === 1 ? "order" : "orders"}
                      </div>
                    </div>
                  </>
                );
                return clickable ? (
                  <Link
                    key={d.date}
                    href={`/tools/revenue?${linkParams}&d=${d.date}`}
                    scroll={false}
                    className="group relative flex h-full flex-1 items-end"
                  >
                    {bar}
                  </Link>
                ) : (
                  <div key={d.date} className="group relative flex h-full flex-1 items-end">
                    {bar}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="mt-1 flex gap-1">
            {days.map((d, i) => (
              <span
                key={d.date}
                className={cn(
                  "flex-1 overflow-hidden text-center text-[9px] tabular-nums",
                  clickable && selectedDay === d.date
                    ? "font-semibold text-primary"
                    : "text-muted-foreground/60"
                )}
              >
                {i % labelStep === 0 ? xLabel(d.date) : " "}
              </span>
            ))}
          </div>
        </div>
        {/* Y-axis labels on the far side */}
        <div className="relative h-44 w-12 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">
          {[1, 0.5].map((f) => (
            <span
              key={f}
              className="absolute right-0 translate-y-1/2"
              style={{ bottom: `${f * 100}%` }}
            >
              {moneyCompact(max * f)}
            </span>
          ))}
          <span className="absolute bottom-0 right-0">$0</span>
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground/70">
        {note ??
          "What customers paid (incl. tax & shipping), excluding test and cancelled orders. Days roll over at midnight Pacific. Click a day for its breakdown."}
      </p>
    </Card>
  );
}

function toChartDays(
  rows: RevenueDaily[],
  displayCurrency: string | null,
  rates: FxRates,
  range: ChartRange
): { days: ChartDay[]; currency: string } {
  const raw = rows
    .filter((r) => r.date >= range.start && r.date <= range.end)
    .sort((a, b) => a.date.localeCompare(b.date));
  const currency = displayCurrency ?? raw[raw.length - 1]?.currency ?? "CAD";
  const days = raw.map((d) => ({
    date: d.date,
    orders: d.orders,
    revenue: displayCurrency
      ? convertCurrency(d.revenue, d.currency, displayCurrency, rates)
      : d.revenue,
  }));
  return { days, currency };
}

function DailyChart({
  rows,
  label,
  displayCurrency,
  rates,
  linkParams,
  selectedDay,
  range,
}: {
  rows: RevenueDaily[];
  label: string;
  displayCurrency: string | null;
  rates: FxRates;
  linkParams: string;
  selectedDay: string | null;
  range: ChartRange;
}) {
  const { days, currency } = toChartDays(rows, displayCurrency, rates, range);
  if (days.length === 0) return null;
  const granularity = granularityFor(range.days);
  return (
    <BarChart
      title={`${label} · ${range.title} (${currency})`}
      days={bucketDays(days, granularity)}
      currency={currency}
      linkParams={linkParams}
      selectedDay={selectedDay}
      granularity={granularity}
    />
  );
}

// Shopify + Amazon summed per day in one currency.
function CombinedChart({
  shopRows,
  amazonRows,
  displayCurrency,
  rates,
  linkParams,
  selectedDay,
  range,
}: {
  shopRows: RevenueDaily[];
  amazonRows: RevenueDaily[];
  displayCurrency: string;
  rates: FxRates;
  linkParams: string;
  selectedDay: string | null;
  range: ChartRange;
}) {
  const byDate = new Map<string, ChartDay>();
  for (const row of [...shopRows, ...amazonRows]) {
    if (row.date < range.start || row.date > range.end) continue;
    const existing = byDate.get(row.date) ?? { date: row.date, revenue: 0, orders: 0 };
    existing.revenue += convertCurrency(row.revenue, row.currency, displayCurrency, rates);
    existing.orders += row.orders;
    byDate.set(row.date, existing);
  }
  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (days.length === 0) return null;
  const granularity = granularityFor(range.days);
  return (
    <BarChart
      title={`All channels · ${range.title} (${displayCurrency})`}
      days={bucketDays(days, granularity)}
      currency={displayCurrency}
      linkParams={linkParams}
      selectedDay={selectedDay}
      granularity={granularity}
      note={`Shopify + Amazon combined, converted to ${displayCurrency} at the ECB daily rate.${granularity === "day" ? " Click a day for its breakdown." : ""}`}
    />
  );
}

// Breakdown card for one clicked day, with prev/next day cycling.
function DayDetailCard({
  day,
  shopRows,
  amazonRows,
  displayCurrency,
  rates,
  linkParams,
  today,
}: {
  day: string;
  shopRows: RevenueDaily[];
  amazonRows: RevenueDaily[];
  displayCurrency: string | null;
  rates: FxRates;
  linkParams: string;
  today: string;
}) {
  const shop = shopRows.find((r) => r.date === day);
  const amazon = amazonRows.find((r) => r.date === day);
  const totalCur = displayCurrency ?? "CAD";
  const total =
    (shop ? convertCurrency(shop.revenue, shop.currency, totalCur, rates) : 0) +
    (amazon ? convertCurrency(amazon.revenue, amazon.currency, totalCur, rates) : 0);
  const totalOrders = (shop?.orders ?? 0) + (amazon?.orders ?? 0);

  const shift = (base: string, deltaDays: number) => {
    const d = new Date(`${base}T12:00:00`);
    d.setDate(d.getDate() + deltaDays);
    return d.toISOString().slice(0, 10);
  };
  const prev = shift(day, -1);
  const next = shift(day, 1);

  const line = (row: RevenueDaily | undefined, label: string) => {
    if (!row || row.revenue === 0) {
      return (
        <div key={label} className="flex items-baseline justify-between text-sm">
          <span className="text-muted-foreground">{label}</span>
          <span className="tabular-nums text-muted-foreground/60">
            {row ? money(0, row.currency) : "no data"}
          </span>
        </div>
      );
    }
    const converted = displayCurrency
      ? convertCurrency(row.revenue, row.currency, displayCurrency, rates)
      : row.revenue;
    const cur = displayCurrency ?? row.currency;
    return (
      <div key={label} className="flex items-baseline justify-between text-sm">
        <span className="text-muted-foreground">
          {label}
          <span className="ml-2 text-xs text-muted-foreground/60">
            {row.orders} {row.orders === 1 ? "order" : "orders"}
          </span>
        </span>
        <span className="font-medium tabular-nums">{money(converted, cur)}</span>
      </div>
    );
  };

  return (
    <Card className="gap-2.5 p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">
          {new Date(`${day}T12:00:00`).toLocaleString("en-US", {
            weekday: "long",
            month: "long",
            day: "numeric",
            year: "numeric",
          })}
        </span>
        <div className="flex items-center gap-1">
          <Link
            href={`/tools/revenue?${linkParams}&d=${prev}`}
            scroll={false}
            className="rounded-md border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Previous day"
          >
            ← {dateLabel(prev)}
          </Link>
          {next <= today && (
            <Link
              href={`/tools/revenue?${linkParams}&d=${next}`}
              scroll={false}
              className="rounded-md border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Next day"
            >
              {dateLabel(next)} →
            </Link>
          )}
          <Link
            href={`/tools/revenue?${linkParams}`}
            scroll={false}
            className="ml-1 rounded-md border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Close day view"
          >
            ✕
          </Link>
        </div>
      </div>
      {line(shop, "NONNA · Shopify")}
      {line(amazon, "NONNA · Amazon")}
      <div className="flex items-baseline justify-between border-t pt-2">
        <span className="text-sm font-semibold">
          Total
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {totalOrders} orders
          </span>
        </span>
        <span className="text-lg font-semibold tabular-nums">{money(total, totalCur)}</span>
      </div>
      {!displayCurrency && (
        <p className="text-[11px] text-muted-foreground/70">
          Total converted to CAD at the ECB daily rate; switch the currency toggle to view
          everything in USD or CAD.
        </p>
      )}
    </Card>
  );
}

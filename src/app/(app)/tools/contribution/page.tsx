import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/lib/current-user";
import { createClient } from "@/lib/supabase/server";
import {
  addBuckets,
  emptyBucket,
  financesConfigured,
  getFinanceRows,
  syncAmazonFinances,
  type FinanceBucket,
} from "@/lib/amazon-finances";
import { vancouverDay } from "@/lib/revenue";
import { FALLBACK_RATES, convertCurrency, type FxRates } from "@/lib/currency";
import { RevenueRefresh } from "@/components/revenue-refresh";
import { Card } from "@/components/ui/card";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { MarginCalc } from "@/types/database";

export const metadata = {
  title: "Contribution · BGBCamp",
};

// First sync pages through 30 days of Amazon financial events.
export const maxDuration = 60;

function money(v: number): string {
  const sign = v < 0 ? "−" : "";
  return `${sign}$${Math.abs(v).toFixed(2)}`;
}

function pct(part: number, whole: number): string {
  if (whole <= 0) return "—";
  return `${((part / whole) * 100).toFixed(1)}%`;
}

function num(value: string | undefined): number {
  const parsed = parseFloat(value ?? "");
  return Number.isNaN(parsed) || parsed < 0 ? 0 : parsed;
}

interface CmNumbers {
  bucket: FinanceBucket;
  netRevenue: number;
  cogs: number;
  cogsKnown: boolean;
  cm1: number;
  amazonFees: number;
  cm2: number;
  adSpend: number;
  cm3: number;
}

// Landed cost per unit (USD) from the saved margin products, keyed by SKU.
function cogsMap(saved: MarginCalc[], rates: FxRates): Map<string, number> {
  const map = new Map<string, number>();
  for (const calc of saved) {
    const sku = calc.sku.trim().toUpperCase();
    if (!sku) continue;
    const d = calc.data;
    const cur = d.costCurrency || "USD";
    const landed = num(d.cogs) + num(d.inbound);
    map.set(sku, convertCurrency(landed, cur, "USD", rates));
  }
  return map;
}

function computeCm(
  bucket: FinanceBucket,
  skuUnits: Map<string, number>,
  unitCogs: Map<string, number>
): CmNumbers {
  const netRevenue = bucket.gross + bucket.promos + bucket.refunds;
  let cogs = 0;
  let known = 0;
  for (const [sku, units] of skuUnits) {
    const per = unitCogs.get(sku);
    if (per !== undefined) {
      cogs += per * units;
      known += units;
    }
  }
  const totalUnits = [...skuUnits.values()].reduce((s, u) => s + u, 0);
  const cm1 = netRevenue - cogs;
  const amazonFees = bucket.referralFees + bucket.fbaFees + bucket.otherFees;
  const cm2 = cm1 + amazonFees;
  const adSpend = 0; // ads connection not wired up yet
  const cm3 = cm2 - adSpend;
  return {
    bucket,
    netRevenue,
    cogs,
    cogsKnown: totalUnits === 0 || known === totalUnits,
    cm1,
    amazonFees,
    cm2,
    adSpend,
    cm3,
  };
}

const PERIODS = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "month", label: "This month" },
  { key: "last-month", label: "Last month" },
] as const;
type PeriodKey = (typeof PERIODS)[number]["key"];

function periodDates(key: PeriodKey): { from: string; to: string } {
  const today = vancouverDay(0).date;
  const [y, m] = today.split("-").map(Number);
  if (key === "today") return { from: today, to: today };
  if (key === "yesterday") {
    const d = vancouverDay(1).date;
    return { from: d, to: d };
  }
  if (key === "month") return { from: `${today.slice(0, 7)}-01`, to: today };
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  return { from: `${prev}-01`, to: `${prev}-31` };
}

export default async function ContributionPage({
  searchParams,
}: {
  searchParams: Promise<{ p?: string }>;
}) {
  const { p } = await searchParams;
  const { role, organization } = await requireCurrentUser();
  if (role !== "owner" && role !== "admin") notFound();
  const selected: PeriodKey = (PERIODS.find((x) => x.key === p)?.key ?? "month") as PeriodKey;

  let syncError: string | null = null;
  try {
    await syncAmazonFinances(organization.id);
  } catch (error) {
    syncError = error instanceof Error ? error.message : "Sync failed.";
  }

  const supabase = await createClient();
  const [rows, { data: savedCalcs }] = await Promise.all([
    getFinanceRows(organization.id),
    supabase
      .from("margin_calcs")
      .select("*")
      .eq("organization_id", organization.id),
  ]);

  let rates: FxRates = FALLBACK_RATES;
  try {
    const res = await fetch(
      "https://api.frankfurter.dev/v1/latest?base=USD&symbols=CAD,MXN,GBP,EUR,JPY,AUD",
      { next: { revalidate: 43200 } }
    );
    if (res.ok) {
      const json = await res.json();
      if (json?.rates) rates = { USD: 1, ...json.rates };
    }
  } catch {
    // fallbacks stand
  }

  const unitCogs = cogsMap((savedCalcs ?? []) as MarginCalc[], rates);

  // Aggregate a date range into one bucket + per-SKU buckets.
  function rangeAggregate(from: string, to: string) {
    const total = emptyBucket();
    const bySku = new Map<string, FinanceBucket>();
    for (const row of rows) {
      if (row.date < from || row.date > to) continue;
      if (row.day?.totals) addBuckets(total, row.day.totals);
      for (const [sku, bucket] of Object.entries(row.day?.bySku ?? {})) {
        const key = sku.trim().toUpperCase();
        if (!bySku.has(key)) bySku.set(key, emptyBucket());
        addBuckets(bySku.get(key)!, bucket);
      }
    }
    const skuUnits = new Map([...bySku].map(([sku, b]) => [sku, b.units]));
    return { total, bySku, cm: computeCm(total, skuUnits, unitCogs) };
  }

  const periods = PERIODS.map((period) => ({
    ...period,
    ...periodDates(period.key),
  })).map((period) => ({ ...period, agg: rangeAggregate(period.from, period.to) }));
  const current = periods.find((x) => x.key === selected)!;
  const configured = financesConfigured() || rows.length > 0;
  const lastSync = rows[0]?.updated_at;

  const skuNames = new Map<string, string>();
  for (const calc of (savedCalcs ?? []) as MarginCalc[]) {
    if (calc.sku.trim()) skuNames.set(calc.sku.trim().toUpperCase(), calc.name);
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Contribution · NONNA</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            CM1 / CM2 / CM3 from real Amazon settlement data. Admin eyes only.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {lastSync && (
            <span className="text-xs text-muted-foreground">Updated {timeAgo(lastSync)}</span>
          )}
          <RevenueRefresh />
        </div>
      </div>

      {syncError && (
        <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          Amazon sync hit a snag (showing last saved numbers): {syncError}
        </p>
      )}

      {!configured ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Waiting on the Amazon app keys — add the AMAZON_* variables in Vercel and this
          dashboard fills itself with 30 days of history.
        </Card>
      ) : (
        <>
          {/* Period cards, Titan style: sales + CM3 headline. */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {periods.map((period) => {
              const cm = period.agg.cm;
              const active = period.key === selected;
              return (
                <Link
                  key={period.key}
                  href={`/tools/contribution?p=${period.key}`}
                  className={cn(
                    "flex flex-col gap-1 rounded-xl border bg-card p-3 transition-colors",
                    active ? "border-primary ring-1 ring-primary" : "hover:bg-muted/40"
                  )}
                >
                  <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {period.label}
                  </span>
                  <span className="text-xl font-semibold tabular-nums tracking-tight">
                    {money(cm.bucket.gross)}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {cm.bucket.units} units · {cm.bucket.orders} orders ·{" "}
                    {cm.bucket.refundUnits} refunds
                  </span>
                  <span
                    className={cn(
                      "text-sm font-semibold tabular-nums",
                      cm.cm3 < 0 ? "text-destructive" : "text-success"
                    )}
                  >
                    CM3 {money(cm.cm3)}
                    <span className="ml-1.5 text-xs font-medium text-muted-foreground">
                      {pct(cm.cm3, cm.netRevenue)}
                    </span>
                  </span>
                </Link>
              );
            })}
          </div>

          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[2fr_3fr]">
            {/* Waterfall for the selected period */}
            <Card className="gap-2.5 p-4">
              <h2 className="text-sm font-medium">{current.label} — breakdown</h2>
              <WaterfallRow label="Gross revenue" value={current.agg.cm.bucket.gross} />
              <WaterfallRow label="Promos" value={current.agg.cm.bucket.promos} />
              <WaterfallRow
                label={`Refunds (${current.agg.cm.bucket.refundUnits})`}
                value={current.agg.cm.bucket.refunds}
              />
              <TotalRow
                label="Net revenue"
                value={current.agg.cm.netRevenue}
                base={current.agg.cm.netRevenue}
              />
              <WaterfallRow
                label={`Cost of goods${current.agg.cm.cogsKnown ? "" : " (some SKUs missing)"}`}
                value={-current.agg.cm.cogs}
              />
              <TotalRow
                label="CM1"
                value={current.agg.cm.cm1}
                base={current.agg.cm.netRevenue}
              />
              <WaterfallRow label="Referral fees" value={current.agg.cm.bucket.referralFees} />
              <WaterfallRow label="FBA fees" value={current.agg.cm.bucket.fbaFees} />
              <WaterfallRow label="Other Amazon fees" value={current.agg.cm.bucket.otherFees} />
              <TotalRow
                label="CM2"
                value={current.agg.cm.cm2}
                base={current.agg.cm.netRevenue}
              />
              <WaterfallRow label="Advertising (not connected)" value={0} muted />
              <TotalRow
                label="CM3"
                value={current.agg.cm.cm3}
                base={current.agg.cm.netRevenue}
                strong
              />
              {!current.agg.cm.cogsKnown && (
                <p className="text-[11px] text-warning">
                  Some sold SKUs have no saved margin product — add them (with cost of
                  goods) in Amazon Margins so CM1 is complete.
                </p>
              )}
              <p className="text-[11px] text-muted-foreground/70">
                From Amazon financial events (settlement data, excl. tax), so numbers match
                what Amazon actually pays out. Ads land in CM3 once the Ads API is
                connected.
              </p>
            </Card>

            {/* Per-product table for the selected period */}
            <Card className="gap-3 p-4">
              <h2 className="text-sm font-medium">{current.label} — by product</h2>
              {current.agg.bySku.size === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  No sales in this period.
                </p>
              ) : (
                <div className="flex flex-col divide-y rounded-lg border text-sm">
                  <div className="flex items-center gap-2 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    <span className="min-w-0 flex-1">Product</span>
                    <span className="w-10 shrink-0 text-right">Units</span>
                    <span className="w-16 shrink-0 text-right">Net rev</span>
                    <span className="w-16 shrink-0 text-right">CM1</span>
                    <span className="w-16 shrink-0 text-right">CM2</span>
                    <span className="w-14 shrink-0 text-right">CM2 %</span>
                  </div>
                  {[...current.agg.bySku.entries()]
                    .sort((a, b) => b[1].gross - a[1].gross)
                    .map(([sku, bucket]) => {
                      const skuUnits = new Map([[sku, bucket.units]]);
                      const cm = computeCm(bucket, skuUnits, unitCogs);
                      return (
                        <div key={sku} className="flex items-center gap-2 px-3 py-2">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">
                              {skuNames.get(sku) ?? sku}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {sku}
                              {!unitCogs.has(sku) && " · no COGS saved"}
                            </span>
                          </span>
                          <span className="w-10 shrink-0 text-right tabular-nums">
                            {bucket.units}
                          </span>
                          <span className="w-16 shrink-0 text-right tabular-nums">
                            {money(cm.netRevenue)}
                          </span>
                          <span className="w-16 shrink-0 text-right tabular-nums">
                            {money(cm.cm1)}
                          </span>
                          <span
                            className={cn(
                              "w-16 shrink-0 text-right font-semibold tabular-nums",
                              cm.cm2 < 0 && "text-destructive"
                            )}
                          >
                            {money(cm.cm2)}
                          </span>
                          <span className="w-14 shrink-0 text-right tabular-nums text-muted-foreground">
                            {pct(cm.cm2, cm.netRevenue)}
                          </span>
                        </div>
                      );
                    })}
                </div>
              )}
              <p className="text-[11px] text-muted-foreground/70">
                COGS joins by SKU from your saved Amazon Margins products (cost of goods +
                inbound, converted to USD).
              </p>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function WaterfallRow({
  label,
  value,
  muted = false,
}: {
  label: string;
  value: number;
  muted?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between text-sm">
      <span className={cn("text-muted-foreground", muted && "text-muted-foreground/50")}>
        {label}
      </span>
      <span className={cn("tabular-nums", muted && "text-muted-foreground/50")}>
        {money(value)}
      </span>
    </div>
  );
}

function TotalRow({
  label,
  value,
  base,
  strong = false,
}: {
  label: string;
  value: number;
  base: number;
  strong?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between border-t pt-1.5 text-sm font-semibold",
        strong && "text-base"
      )}
    >
      <span>{label}</span>
      <span className={cn("tabular-nums", value < 0 && "text-destructive")}>
        {money(value)}
        <span className="ml-1.5 text-xs font-medium text-muted-foreground">
          {pct(value, base)}
        </span>
      </span>
    </div>
  );
}

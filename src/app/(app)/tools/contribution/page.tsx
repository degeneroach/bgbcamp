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
  type OrderedBucket,
} from "@/lib/amazon-finances";
import { vancouverDay } from "@/lib/revenue";
import { FALLBACK_RATES, convertCurrency, type FxRates } from "@/lib/currency";
import { RevenueRefresh } from "@/components/revenue-refresh";
import { LandedCostInput } from "@/components/landed-cost-input";
import { Card } from "@/components/ui/card";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AmazonProduct, MarginCalc } from "@/types/database";

export const metadata = {
  title: "Contribution · BGBCamp",
};

// First sync pages through ~2 months of Amazon financial events.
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

function emptyOrdered(): OrderedBucket {
  return { sales: 0, units: 0, orders: 0 };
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

interface RangeAgg {
  ordered: OrderedBucket;
  orderedBySku: Map<string, OrderedBucket>;
  finance: FinanceBucket;
  financeBySku: Map<string, FinanceBucket>;
}

interface FeeRates {
  /** Negative per-unit averages from posted history. */
  referralPerUnit: number;
  fbaPerUnit: number;
}

interface CmNumbers {
  sales: number;
  units: number;
  orders: number;
  refundUnits: number;
  promos: number;
  refunds: number;
  netRevenue: number;
  cogs: number;
  cogsKnown: boolean;
  cm1: number;
  referralFees: number;
  fbaFees: number;
  otherFees: number;
  amazonFees: number;
  estimatedUnits: number;
  cm2: number;
  adSpend: number;
  cm3: number;
}

function computeCm(
  agg: RangeAgg,
  unitCogs: Map<string, number>,
  rates: FeeRates
): CmNumbers {
  const sales = agg.ordered.sales;
  const promos = agg.finance.promos;
  const refunds = agg.finance.refunds;
  const netRevenue = sales + promos + refunds;

  // COGS per SKU on ordered units; posted (shipped) units stand in where
  // per-SKU ordered data isn't available.
  const skuUnits = new Map<string, number>();
  for (const [sku, bucket] of agg.orderedBySku) skuUnits.set(sku, bucket.units);
  for (const [sku, bucket] of agg.financeBySku) {
    if (!skuUnits.has(sku)) skuUnits.set(sku, bucket.units);
  }
  let cogs = 0;
  let knownUnits = 0;
  let attributedUnits = 0;
  for (const [sku, units] of skuUnits) {
    attributedUnits += units;
    const per = unitCogs.get(sku);
    if (per !== undefined) {
      cogs += per * units;
      knownUnits += units;
    }
  }
  const totalUnits = Math.max(agg.ordered.units, attributedUnits);
  const cm1 = netRevenue - cogs;

  // Amazon posts fees at shipment, so the newest orders have none yet.
  // Estimate fees for those units from the per-unit averages of posted
  // history — the same trick Titan uses for "today".
  const postedUnits = agg.finance.units;
  const estimatedUnits = Math.max(0, agg.ordered.units - postedUnits);
  const referralFees = agg.finance.referralFees + estimatedUnits * rates.referralPerUnit;
  const fbaFees = agg.finance.fbaFees + estimatedUnits * rates.fbaPerUnit;
  const otherFees = agg.finance.otherFees;
  const amazonFees = referralFees + fbaFees + otherFees;

  const cm2 = cm1 + amazonFees;
  const adSpend = 0; // ads connection not wired up yet
  const cm3 = cm2 - adSpend;
  return {
    sales,
    units: agg.ordered.units,
    orders: agg.ordered.orders,
    refundUnits: agg.finance.refundUnits,
    promos,
    refunds,
    netRevenue,
    cogs,
    cogsKnown: totalUnits === 0 || knownUnits >= totalUnits,
    cm1,
    referralFees,
    fbaFees,
    otherFees,
    amazonFees,
    estimatedUnits,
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

function monthRange(offset: number): { from: string; to: string } {
  const today = vancouverDay(0).date;
  let [y, m] = today.split("-").map(Number);
  m -= offset;
  while (m < 1) {
    m += 12;
    y -= 1;
  }
  const prefix = `${y}-${String(m).padStart(2, "0")}`;
  const to = offset === 0 ? today : `${prefix}-31`;
  return { from: `${prefix}-01`, to };
}

function periodDates(key: PeriodKey): { from: string; to: string } {
  if (key === "today") {
    const d = vancouverDay(0).date;
    return { from: d, to: d };
  }
  if (key === "yesterday") {
    const d = vancouverDay(1).date;
    return { from: d, to: d };
  }
  if (key === "month") return monthRange(0);
  return monthRange(1);
}

// The range each period is compared against for the % badge.
function compareDates(key: PeriodKey): { from: string; to: string } | null {
  if (key === "today") return periodDates("yesterday");
  if (key === "yesterday") {
    const d = vancouverDay(2).date;
    return { from: d, to: d };
  }
  if (key === "month") return monthRange(1);
  return monthRange(2);
}

function rangeLabel(from: string, to: string): string {
  const [y, m, d] = from.split("-");
  const month = new Date(`${from}T12:00:00`).toLocaleString("en-US", { month: "short" });
  if (from === to) return `${y} ${month} ${d}`;
  return `${y} ${month} ${from.slice(8)}–${to.slice(8)}`;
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
  const [rows, { data: savedCalcs }, { data: productRows }] = await Promise.all([
    getFinanceRows(organization.id),
    supabase.from("margin_calcs").select("*").eq("organization_id", organization.id),
    supabase.from("amazon_products").select("*").eq("organization_id", organization.id),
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

  // Effective landed cost per SKU: the editable per-product value on this
  // page wins; the margins calculator's landed cost is the fallback.
  const marginsCogs = cogsMap((savedCalcs ?? []) as MarginCalc[], rates);
  const products = new Map<string, AmazonProduct>(
    ((productRows ?? []) as AmazonProduct[]).map((p) => [p.sku.toUpperCase(), p])
  );
  const unitCogs = new Map(marginsCogs);
  for (const [sku, product] of products) {
    if (product.landed_cost !== null) unitCogs.set(sku, Number(product.landed_cost));
  }

  // Trailing per-unit fee averages from posted history, for estimating fees
  // on orders Amazon hasn't posted yet.
  let histUnits = 0;
  let histReferral = 0;
  let histFba = 0;
  for (const row of rows) {
    const t = row.day?.totals;
    if (!t || t.units <= 0) continue;
    histUnits += t.units;
    histReferral += t.referralFees;
    histFba += t.fbaFees;
  }
  const feeRates: FeeRates = {
    referralPerUnit: histUnits > 0 ? histReferral / histUnits : 0,
    fbaPerUnit: histUnits > 0 ? histFba / histUnits : 0,
  };

  function rangeAggregate(from: string, to: string): RangeAgg {
    const agg: RangeAgg = {
      ordered: emptyOrdered(),
      orderedBySku: new Map(),
      finance: emptyBucket(),
      financeBySku: new Map(),
    };
    for (const row of rows) {
      if (row.date < from || row.date > to) continue;
      const day = row.day;
      if (day?.totals) addBuckets(agg.finance, day.totals);
      for (const [sku, bucket] of Object.entries(day?.bySku ?? {})) {
        const key = sku.trim().toUpperCase();
        if (!agg.financeBySku.has(key)) agg.financeBySku.set(key, emptyBucket());
        addBuckets(agg.financeBySku.get(key)!, bucket);
      }
      const ordered = day?.ordered;
      if (ordered?.totals) {
        agg.ordered.sales += ordered.totals.sales;
        agg.ordered.units += ordered.totals.units;
        agg.ordered.orders += ordered.totals.orders;
      }
      for (const [sku, bucket] of Object.entries(ordered?.bySku ?? {})) {
        const key = sku.trim().toUpperCase();
        const existing = agg.orderedBySku.get(key) ?? emptyOrdered();
        existing.sales += bucket.sales;
        existing.units += bucket.units;
        existing.orders += bucket.orders;
        agg.orderedBySku.set(key, existing);
      }
    }
    return agg;
  }

  const oldestStored = rows[rows.length - 1]?.date ?? "9999-12-31";
  const periods = PERIODS.map((period) => {
    const dates = periodDates(period.key);
    const agg = rangeAggregate(dates.from, dates.to);
    const cm = computeCm(agg, unitCogs, feeRates);
    const compare = compareDates(period.key);
    // Only show a % badge when the comparison range is fully stored —
    // comparing October against four stored days of September reads +1000%.
    const compareSales =
      compare && compare.from >= oldestStored
        ? computeCm(rangeAggregate(compare.from, compare.to), unitCogs, feeRates).sales
        : 0;
    const delta = compareSales > 0 ? ((cm.sales - compareSales) / compareSales) * 100 : null;
    return { ...period, ...dates, agg, cm, delta };
  });
  const current = periods.find((x) => x.key === selected)!;
  const configured = financesConfigured() || rows.length > 0;
  const lastSync = rows[0]?.updated_at;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Contribution · NONNA</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            CM1 / CM2 / CM3 — sales by order date, fees from Amazon settlement data.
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
          dashboard fills itself with two months of history.
        </Card>
      ) : (
        <>
          {/* Titan-style period cards: full stat block in each. */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {periods.map((period) => {
              const cm = period.cm;
              const active = period.key === selected;
              return (
                <Link
                  key={period.key}
                  href={`/tools/contribution?p=${period.key}`}
                  className={cn(
                    "flex flex-col gap-2 rounded-xl border bg-card p-3.5 transition-colors",
                    active ? "border-primary ring-1 ring-primary" : "hover:bg-muted/40"
                  )}
                >
                  <div className="flex flex-col">
                    <span className="text-sm font-semibold">{period.label}</span>
                    <span className="text-[11px] text-muted-foreground">
                      {rangeLabel(period.from, period.to)}
                    </span>
                  </div>
                  <div className="flex flex-col">
                    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      Sales
                      {period.delta !== null && (
                        <span
                          className={cn(
                            "rounded-full px-1.5 py-px text-[10px] font-semibold",
                            period.delta >= 0
                              ? "bg-success-soft text-success"
                              : "bg-destructive/10 text-destructive"
                          )}
                        >
                          {period.delta >= 0 ? "+" : ""}
                          {period.delta.toFixed(1)}%
                        </span>
                      )}
                    </span>
                    <span className="text-xl font-semibold tabular-nums tracking-tight">
                      {money(cm.sales)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px]">
                    <div className="flex flex-col">
                      <span className="text-muted-foreground">Orders / Units / Refunds</span>
                      <span className="font-medium tabular-nums">
                        {cm.orders}/{cm.units}/{cm.refundUnits}
                      </span>
                    </div>
                    <div className="flex flex-col">
                      <span className="text-muted-foreground">Net revenue</span>
                      <span className="font-medium tabular-nums">{money(cm.netRevenue)}</span>
                    </div>
                    <div className="flex flex-col">
                      <span className="text-muted-foreground">Ad cost · TACoS</span>
                      <span className="font-medium tabular-nums">$0.00 · 0%</span>
                    </div>
                    <div className="flex flex-col">
                      <span className="text-muted-foreground">CM3 · CM3 %</span>
                      <span
                        className={cn(
                          "font-semibold tabular-nums",
                          cm.cm3 < 0 ? "text-destructive" : "text-success"
                        )}
                      >
                        {money(cm.cm3)} · {pct(cm.cm3, cm.netRevenue)}
                      </span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>

          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[2fr_3fr]">
            {/* Waterfall for the selected period */}
            <Card className="gap-2.5 p-4">
              <h2 className="text-sm font-medium">{current.label} — breakdown</h2>
              <WaterfallRow label="Gross revenue (ordered)" value={current.cm.sales} />
              <WaterfallRow label="Promos" value={current.cm.promos} />
              <WaterfallRow
                label={`Refunds (${current.cm.refundUnits})`}
                value={current.cm.refunds}
              />
              <TotalRow label="Net revenue" value={current.cm.netRevenue} base={current.cm.netRevenue} />
              <WaterfallRow
                label={`Cost of goods${current.cm.cogsKnown ? "" : " (some SKUs missing)"}`}
                value={-current.cm.cogs}
              />
              <TotalRow label="CM1" value={current.cm.cm1} base={current.cm.netRevenue} />
              <WaterfallRow
                label={`Referral fees${current.cm.estimatedUnits > 0 ? " (incl. est.)" : ""}`}
                value={current.cm.referralFees}
              />
              <WaterfallRow
                label={`FBA fees${current.cm.estimatedUnits > 0 ? " (incl. est.)" : ""}`}
                value={current.cm.fbaFees}
              />
              <WaterfallRow label="Other Amazon fees" value={current.cm.otherFees} />
              <TotalRow label="CM2" value={current.cm.cm2} base={current.cm.netRevenue} />
              <WaterfallRow label="Advertising (not connected)" value={0} muted />
              <TotalRow label="CM3" value={current.cm.cm3} base={current.cm.netRevenue} strong />
              {!current.cm.cogsKnown && (
                <p className="text-[11px] text-warning">
                  Some sold SKUs have no saved margin product — add them (with cost of goods)
                  in Amazon Margins so CM1 is complete.
                </p>
              )}
              {current.cm.estimatedUnits > 0 && (
                <p className="text-[11px] text-muted-foreground">
                  Fees include estimates for {current.cm.estimatedUnits} units Amazon
                  hasn&apos;t posted yet, using your trailing per-unit averages (
                  {money(feeRates.referralPerUnit)} referral, {money(feeRates.fbaPerUnit)} FBA
                  per unit). They true up automatically as Amazon posts the real charges.
                </p>
              )}
              <p className="text-[11px] text-muted-foreground/70">
                Sales count orders when placed (like Titan). Promos, refunds, and fees come
                from Amazon&apos;s posted financial events. Ads land in CM3 once the Ads API
                is connected.
              </p>
            </Card>

            {/* Per-product table for the selected period */}
            <Card className="gap-3 p-4">
              <h2 className="text-sm font-medium">{current.label} — by product</h2>
              {current.agg.orderedBySku.size === 0 && current.agg.financeBySku.size === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  No sales in this period.
                </p>
              ) : (
                <div className="flex flex-col divide-y rounded-lg border text-sm">
                  <div className="flex items-center gap-2 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    <span className="min-w-0 flex-1">Product</span>
                    <span className="w-10 shrink-0 text-right">Units</span>
                    <span className="w-16 shrink-0 text-right">Sales</span>
                    <span className="w-20 shrink-0 text-right">Landed $/u</span>
                    <span className="w-16 shrink-0 text-right">Fees</span>
                    <span className="w-16 shrink-0 text-right">CM2</span>
                    <span className="w-12 shrink-0 text-right">CM2 %</span>
                  </div>
                  {[...new Set([
                    ...current.agg.orderedBySku.keys(),
                    ...current.agg.financeBySku.keys(),
                  ])]
                    .map((sku) => {
                      const ordered = current.agg.orderedBySku.get(sku) ?? emptyOrdered();
                      const finance = current.agg.financeBySku.get(sku) ?? emptyBucket();
                      const skuAgg: RangeAgg = {
                        ordered,
                        orderedBySku: new Map([[sku, ordered]]),
                        finance,
                        financeBySku: new Map([[sku, finance]]),
                      };
                      return { sku, cm: computeCm(skuAgg, unitCogs, feeRates) };
                    })
                    .sort((a, b) => b.cm.sales - a.cm.sales)
                    .map(({ sku, cm }) => {
                      const product = products.get(sku);
                      const marginName = ((savedCalcs ?? []) as MarginCalc[]).find(
                        (c) => c.sku.trim().toUpperCase() === sku
                      )?.name;
                      return (
                        <div key={sku} className="flex items-center gap-2.5 px-3 py-2">
                          {product?.image_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={product.image_url}
                              alt=""
                              className="h-10 w-10 shrink-0 rounded-md border bg-white object-contain"
                            />
                          ) : (
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border bg-muted text-xs font-semibold text-muted-foreground">
                              {sku.slice(0, 2)}
                            </div>
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium leading-tight">
                              {product?.title ?? marginName ?? sku}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {sku}
                              {!unitCogs.has(sku) && " · set a landed cost →"}
                            </span>
                          </span>
                          <span className="w-10 shrink-0 text-right tabular-nums">{cm.units}</span>
                          <span className="w-16 shrink-0 text-right tabular-nums">
                            {money(cm.sales)}
                          </span>
                          {product ? (
                            <LandedCostInput
                              key={`${sku}:${product.landed_cost ?? ""}`}
                              sku={sku}
                              value={
                                product.landed_cost !== null
                                  ? Number(product.landed_cost)
                                  : null
                              }
                              fallback={marginsCogs.get(sku) ?? null}
                            />
                          ) : (
                            <span className="w-20 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                              {marginsCogs.has(sku) ? money(marginsCogs.get(sku)!) : "—"}
                            </span>
                          )}
                          <span className="w-16 shrink-0 text-right tabular-nums text-muted-foreground">
                            {money(cm.amazonFees)}
                          </span>
                          <span
                            className={cn(
                              "w-16 shrink-0 text-right font-semibold tabular-nums",
                              cm.cm2 < 0 && "text-destructive"
                            )}
                          >
                            {money(cm.cm2)}
                          </span>
                          <span className="w-12 shrink-0 text-right tabular-nums text-muted-foreground">
                            {pct(cm.cm2, cm.netRevenue)}
                          </span>
                        </div>
                      );
                    })}
                </div>
              )}
              <p className="text-[11px] text-muted-foreground/70">
                Type a landed cost per unit (USD) right in the table — it saves to the
                product and drives CM1 everywhere. Leave it blank to fall back to the
                matching SKU in the Amazon Margins calculator (cost of goods + inbound).
                Images and names come from your Amazon listings.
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

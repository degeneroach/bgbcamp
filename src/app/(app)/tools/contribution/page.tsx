import Link from "next/link";
import { notFound } from "next/navigation";
import { Poppins } from "next/font/google";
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
import {
  ContributionMoreInfo,
  type MoreInfoNumbers,
} from "@/components/contribution-more-info";
import { Card } from "@/components/ui/card";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AmazonProduct, MarginCalc } from "@/types/database";

export const metadata = {
  title: "Contribution · BGBCamp",
};

// First sync pages through ~2 months of Amazon financial events.
export const maxDuration = 60;

// Titan Tools runs on Poppins — load it just for this page.
const poppins = Poppins({ subsets: ["latin"], weight: ["400", "500", "600", "700"] });

// Titan's period-card accent colors, sampled from app.titantools.com.
const ACCENTS: Record<PeriodKey, string> = {
  today: "#D49700",
  yesterday: "#5D94C6",
  month: "#B4C780",
  "last-month": "#319889",
};

function money(v: number): string {
  const sign = v < 0 ? "−" : "";
  return `${sign}$${Math.abs(v).toFixed(2)}`;
}

function pct(part: number, whole: number): string {
  if (whole <= 0) return "—";
  return `${((part / whole) * 100).toFixed(2)}%`;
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

// Days covered by a period so far — for the units/day figure.
function daysCovered(key: PeriodKey): number {
  if (key === "today" || key === "yesterday") return 1;
  if (key === "month") return Number(vancouverDay(0).date.slice(8)) || 1;
  const { from } = periodDates("last-month");
  const [y, m] = from.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

function rangeLabel(from: string, to: string): string {
  const [y, , d] = from.split("-");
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
    ((productRows ?? []) as AmazonProduct[]).map((pr) => [pr.sku.toUpperCase(), pr])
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
    return { ...period, ...dates, agg, cm, delta, days: daysCovered(period.key) };
  });
  const current = periods.find((x) => x.key === selected)!;
  const configured = financesConfigured() || rows.length > 0;
  const lastSync = rows[0]?.updated_at;

  // Per-product rows for the selected period. Where per-SKU ordered data
  // hasn't backfilled yet, the settlement numbers stand in for sales.
  const skuRows = [
    ...new Set([...current.agg.orderedBySku.keys(), ...current.agg.financeBySku.keys()]),
  ]
    .map((sku) => {
      const orderedRaw = current.agg.orderedBySku.get(sku);
      const finance = current.agg.financeBySku.get(sku) ?? emptyBucket();
      const ordered =
        orderedRaw ?? { sales: finance.gross, units: finance.units, orders: finance.orders };
      const skuAgg: RangeAgg = {
        ordered,
        orderedBySku: new Map([[sku, ordered]]),
        finance,
        financeBySku: new Map([[sku, finance]]),
      };
      // Settlement data doesn't carry per-SKU order counts; don't show a fake 0.
      const ordersKnown = orderedRaw !== undefined || ordered.orders > 0;
      return { sku, ordersKnown, cm: computeCm(skuAgg, unitCogs, feeRates) };
    })
    .sort((a, b) => b.cm.sales - a.cm.sales);

  return (
    <div className={cn(poppins.className, "mx-auto flex w-full max-w-6xl flex-col gap-5")}>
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
          {/* Titan-style period cards. */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {periods.map((period) => {
              const cm = period.cm;
              const active = period.key === selected;
              const accent = ACCENTS[period.key];
              const moreNumbers: MoreInfoNumbers = {
                sales: cm.sales,
                promosAndRefunds: cm.promos + cm.refunds,
                netRevenue: cm.netRevenue,
                cogs: cm.cogs,
                cogsKnown: cm.cogsKnown,
                cm1: cm.cm1,
                fbaFees: cm.fbaFees,
                referralFees: cm.referralFees,
                otherFees: cm.otherFees,
                amazonFees: cm.amazonFees,
                cm2: cm.cm2,
                adSpend: cm.adSpend,
                cm3: cm.cm3,
                units: cm.units,
                orders: cm.orders,
                refundUnits: cm.refundUnits,
                unitsPerDay: cm.units / period.days,
                estimatedUnits: cm.estimatedUnits,
              };
              return (
                <div
                  key={period.key}
                  className={cn(
                    "relative flex flex-col overflow-visible rounded-[10px] bg-white shadow-[0_2px_10px_rgba(0,0,0,0.25)]",
                    active && "border-b-4"
                  )}
                  style={active ? { borderBottomColor: accent } : undefined}
                >
                  <Link
                    href={`/tools/contribution?p=${period.key}`}
                    className="flex flex-1 flex-col"
                  >
                    {/* Header band: filled with the accent when selected,
                        thin accent top bar otherwise — exactly Titan. */}
                    <div
                      className={cn(
                        "rounded-t-[10px] px-4 pb-2 pt-2.5",
                        active ? "text-white" : "border-t-4 text-black"
                      )}
                      style={active ? { backgroundColor: accent } : { borderTopColor: accent }}
                    >
                      <div className="text-[17px] font-medium leading-tight">
                        {period.label}
                      </div>
                      <div
                        className={cn(
                          "text-xs",
                          active ? "text-white/90" : "text-[#6d6d6d]"
                        )}
                      >
                        {rangeLabel(period.from, period.to)}
                      </div>
                    </div>

                    <div className="flex flex-1 flex-col px-4 pb-2 pt-2 text-[#363636]">
                      <div className="flex items-center gap-2 text-[13px]">
                        Sales
                        {period.delta !== null && (
                          <span
                            className={cn(
                              "rounded-full px-2 py-px text-xs font-medium tabular-nums",
                              period.delta >= 0
                                ? "bg-[#05BE39]/20 text-[#05BE39]"
                                : "bg-[#CF2929]/20 text-[#CF2929]"
                            )}
                          >
                            {period.delta >= 0 ? "+" : ""}
                            {period.delta.toFixed(2)}%
                          </span>
                        )}
                      </div>
                      <div className="text-[22px] font-semibold tabular-nums leading-tight text-black">
                        {money(cm.sales)}
                      </div>

                      <div className="mt-2 grid grid-cols-[1.5fr_1fr] gap-x-2 gap-y-0 border-t border-[#f0f0f0] pt-2">
                        <CardStat
                          label="Orders/Units/Refunds"
                          value={`${cm.orders}/${cm.units}/${cm.refundUnits}`}
                        />
                        <CardStat label="Units / Day" value={(cm.units / period.days).toFixed(1)} />
                      </div>
                      <div className="mt-1.5 grid grid-cols-[1.5fr_1fr] gap-x-2 gap-y-0 border-t border-[#f0f0f0] pt-2">
                        <CardStat label="Advertising Cost" value="$0.00" muted />
                        <CardStat label="TACoS % (Net)" value="—" muted />
                      </div>
                      <div className="mt-1.5 grid grid-cols-[1.5fr_1fr] gap-x-2 gap-y-0 border-t border-[#f0f0f0] pt-2">
                        <CardStat label="CM3" value={money(cm.cm3)} negative={cm.cm3 < 0} />
                        <CardStat
                          label="CM3 %"
                          value={pct(cm.cm3, cm.netRevenue)}
                          negative={cm.cm3 < 0}
                        />
                      </div>
                    </div>
                  </Link>
                  <ContributionMoreInfo n={moreNumbers} />
                </div>
              );
            })}
          </div>

          {/* Titan-style products table for the selected period. */}
          <div className="overflow-visible rounded-[10px] bg-white text-[#262626] shadow-[0_2px_10px_rgba(0,0,0,0.25)]">
            <div className="flex items-end justify-between gap-3 px-4 pt-3.5">
              <div className="flex items-end gap-5">
                <span className="pb-2.5 text-[15px] font-semibold">
                  {rangeLabel(current.from, current.to)}
                </span>
                <span className="border-b-2 border-[#D49700] pb-2 text-sm font-medium text-black">
                  Products
                </span>
              </div>
              <span className="pb-2.5 text-xs text-[#6d6d6d]">
                {skuRows.length} product{skuRows.length === 1 ? "" : "s"}
              </span>
            </div>
            <div className="border-t border-[#ececec]" />

            {skuRows.length === 0 ? (
              <p className="py-10 text-center text-sm text-[#6d6d6d]">
                No sales in this period.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[920px] border-collapse text-left">
                  <thead>
                    <tr className="bg-[#fafafa] text-[11px] font-semibold text-[#363636]">
                      <th className="px-4 py-2.5 font-semibold">Products</th>
                      <th className="px-3 py-2.5 font-semibold">Best Sellers Rank</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Sales</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Order Items</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Units</th>
                      <th className="px-3 py-2.5 text-right font-semibold">% Refunds</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Landed $/U</th>
                      <th className="px-3 py-2.5 text-right font-semibold">CM3</th>
                      <th className="px-3 py-2.5 pr-4 text-right font-semibold">CM3 %</th>
                    </tr>
                  </thead>
                  <tbody className="text-xs">
                    {skuRows.map(({ sku, ordersKnown, cm }) => {
                      const product = products.get(sku);
                      const marginName = ((savedCalcs ?? []) as MarginCalc[]).find(
                        (c) => c.sku.trim().toUpperCase() === sku
                      )?.name;
                      const bsr = product?.bsr ?? null;
                      return (
                        <tr key={sku} className="border-t border-[#f0f0f0] align-middle">
                          <td className="max-w-[300px] px-4 py-2.5">
                            <div className="flex items-center gap-3">
                              {product?.image_url ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={product.image_url}
                                  alt=""
                                  className="h-12 w-12 shrink-0 rounded-md border border-[#ececec] bg-white object-contain p-0.5"
                                />
                              ) : (
                                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md border border-[#ececec] bg-[#fafafa] text-xs font-semibold text-[#9a9a9a]">
                                  {sku.slice(0, 2)}
                                </div>
                              )}
                              <div className="min-w-0">
                                <div className="line-clamp-2 text-xs font-medium leading-snug text-[#262626]">
                                  {product?.title ?? marginName ?? sku}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px]">
                                  {product?.asin ? (
                                    <a
                                      href={`https://www.amazon.com/dp/${product.asin}`}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="font-medium text-[#D49700] hover:underline"
                                    >
                                      {product.asin} ↗
                                    </a>
                                  ) : (
                                    <span className="text-[#9a9a9a]">{sku}</span>
                                  )}
                                  {product?.price != null && (
                                    <span className="text-[#6d6d6d]">
                                      ${Number(product.price).toFixed(2)}
                                    </span>
                                  )}
                                  {product?.fba_stock != null && (
                                    <span className="text-[#6d6d6d]">
                                      FBA Stock: {product.fba_stock}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] text-[#9a9a9a]">
                                  {sku}
                                  {!unitCogs.has(sku) && " · set a landed cost →"}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-[11px] leading-snug text-[#363636]">
                            {bsr && bsr.length > 0
                              ? bsr.slice(0, 2).map((b) => (
                                  <div key={b.title}>
                                    #{b.rank.toLocaleString()} {b.title}
                                  </div>
                                ))
                              : "—"}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {money(cm.sales)}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {ordersKnown ? cm.orders : "—"}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{cm.units}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {cm.units > 0
                              ? `${((cm.refundUnits / cm.units) * 100).toFixed(0)}%`
                              : "0%"}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex justify-end">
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
                                <span className="text-right text-[11px] tabular-nums text-[#9a9a9a]">
                                  {marginsCogs.has(sku) ? money(marginsCogs.get(sku)!) : "—"}
                                </span>
                              )}
                            </div>
                          </td>
                          <td
                            className={cn(
                              "px-3 py-2.5 text-right font-semibold tabular-nums",
                              cm.cm3 < 0 ? "text-[#CF2929]" : "text-[#262626]"
                            )}
                          >
                            {money(cm.cm3)}
                          </td>
                          <td
                            className={cn(
                              "px-3 py-2.5 pr-4 text-right tabular-nums",
                              cm.cm3 < 0 ? "text-[#CF2929]" : "text-[#363636]"
                            )}
                          >
                            {pct(cm.cm3, cm.netRevenue)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#ececec] px-4 py-2.5 text-[11px] text-[#9a9a9a]">
              <span>
                Showing 1 to {skuRows.length} of {skuRows.length} entries
              </span>
              <span>
                Landed cost is editable right in the table · images, prices and ranks come
                from your Amazon listings.
              </span>
            </div>
          </div>

          {!current.cm.cogsKnown && (
            <p className="text-xs text-warning">
              Some sold SKUs have no landed cost yet — type one into the table (or add the
              SKU in Amazon Margins) so CM1 is complete.
            </p>
          )}
          <p className="text-[11px] text-muted-foreground/70">
            Sales count orders when placed (like Titan). Promos, refunds, and fees come from
            Amazon&apos;s posted financial events; fees on unposted units are estimated from
            trailing averages and true up automatically. Advertising cost and TACoS fill in
            once the Amazon Ads API is connected.
          </p>
        </>
      )}
    </div>
  );
}

function CardStat({
  label,
  value,
  muted = false,
  negative = false,
}: {
  label: string;
  value: string;
  muted?: boolean;
  negative?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col pb-0.5">
      <span
        className={cn(
          "whitespace-nowrap text-[10px] leading-tight",
          muted ? "text-[#b5b5b5]" : "text-[#6d6d6d]"
        )}
      >
        {label}
      </span>
      <span
        className={cn(
          "text-[13px] font-medium tabular-nums leading-snug",
          muted ? "text-[#b5b5b5]" : negative ? "text-[#CF2929]" : "text-[#262626]"
        )}
      >
        {value}
      </span>
    </div>
  );
}

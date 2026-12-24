"use client";

import { useEffect, useRef, useState } from "react";

// Titan-style "More" footer + MORE INFO overlay for the Contribution page
// period cards. All figures are precomputed on the server and passed in.
export interface MoreInfoNumbers {
  sales: number;
  promosAndRefunds: number;
  netRevenue: number;
  cogs: number;
  cogsKnown: boolean;
  cm1: number;
  fbaFees: number;
  referralFees: number;
  otherFees: number;
  amazonFees: number;
  cm2: number;
  adSpend: number;
  cm3: number;
  units: number;
  orders: number;
  refundUnits: number;
  unitsPerDay: number;
  estimatedUnits: number;
}

function money(v: number): string {
  const sign = v < 0 ? "−" : "";
  return `${sign}$${Math.abs(v).toFixed(2)}`;
}

function pct(part: number, whole: number): string {
  if (whole <= 0) return "—";
  return `${((part / whole) * 100).toFixed(2)}%`;
}

function Row({
  label,
  value,
  bold = false,
  muted = false,
  indent = false,
}: {
  label: string;
  value: string;
  bold?: boolean;
  muted?: boolean;
  indent?: boolean;
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-3 py-[3px] text-[13px] leading-snug ${
        bold ? "font-semibold text-black" : "text-[#363636]"
      } ${muted ? "text-[#9a9a9a]" : ""} ${indent ? "pl-4 text-[12px]" : ""}`}
    >
      <span>{label}</span>
      <span className="whitespace-nowrap tabular-nums">{value}</span>
    </div>
  );
}

export function ContributionMoreInfo({ n }: { n: MoreInfoNumbers }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className="block w-full border-t border-[#ececec] bg-white py-2 text-center text-[13px] font-semibold text-[#5DC6B7] transition-colors hover:text-[#38a493]"
      >
        More
      </button>

      {open && (
        <div
          ref={boxRef}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className="absolute inset-x-0 top-11 z-30 rounded-lg bg-white p-4 text-left shadow-[0_8px_30px_rgba(0,0,0,0.35)]"
        >
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[13px] font-semibold tracking-wide text-[#363636]">
              MORE INFO
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="text-lg leading-none text-[#b5b5b5] hover:text-[#363636]"
            >
              ×
            </button>
          </div>

          <Row label="Gross Revenue" value={money(n.sales)} />
          <Row label="Refunds & Promos" value={money(n.promosAndRefunds)} />
          <Row label="Total Net Revenue" value={money(n.netRevenue)} bold />
          <Row
            label={`Cost of Goods${n.cogsKnown ? "" : " (some SKUs missing)"}`}
            value={money(-n.cogs)}
          />
          <Row label="CM1" value={pct(n.cm1, n.netRevenue)} bold />

          <div className="my-1 border-t border-[#f0f0f0]" />
          <Row label="Amazon Fees" value={money(n.amazonFees)} />
          <Row label="FBA Fulfilment Fee" value={money(n.fbaFees)} indent />
          <Row label="Referral Fee" value={money(n.referralFees)} indent />
          {n.otherFees !== 0 && <Row label="Other Fees" value={money(n.otherFees)} indent />}
          <Row label="CM2" value={pct(n.cm2, n.netRevenue)} bold />

          <div className="my-1 border-t border-[#f0f0f0]" />
          <Row label="Advertising Cost (not connected)" value={money(-n.adSpend)} muted />
          <Row label="CM3" value={pct(n.cm3, n.netRevenue)} bold />
          <Row label="CM3 $" value={money(n.cm3)} indent />

          <div className="my-1 border-t border-[#f0f0f0]" />
          <Row label="Units Sold" value={String(n.units)} />
          <Row label="Orders" value={String(n.orders)} />
          <Row label="Refund Units" value={String(n.refundUnits)} />
          <Row label="Units / Day" value={n.unitsPerDay.toFixed(1)} />

          {n.estimatedUnits > 0 && (
            <p className="mt-2 text-[10px] leading-snug text-[#9a9a9a]">
              Fees include estimates for {n.estimatedUnits} units Amazon hasn&apos;t posted
              yet; they true up as the real charges land.
            </p>
          )}
        </div>
      )}
    </>
  );
}

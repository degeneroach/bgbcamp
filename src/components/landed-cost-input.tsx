"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setLandedCost } from "@/app/(app)/tools/contribution/actions";
import { toast } from "sonner";

// Inline landed-cost (USD/unit) editor on the Contribution product rows.
// Type, then Enter or click away to save. Empty falls back to the margins
// calculator's landed cost for that SKU (shown as the placeholder).
export function LandedCostInput({
  sku,
  value,
  fallback,
}: {
  sku: string;
  value: number | null;
  fallback: number | null;
}) {
  const initial = value !== null ? String(value) : "";
  const [draft, setDraft] = useState(initial);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function commit() {
    const trimmed = draft.trim();
    if (trimmed === initial.trim()) return;
    const parsed = trimmed === "" ? null : parseFloat(trimmed);
    if (parsed !== null && (Number.isNaN(parsed) || parsed < 0)) {
      setDraft(initial);
      return;
    }
    startTransition(async () => {
      const result = await setLandedCost(sku, parsed);
      if (!result.ok) {
        toast.error(result.error ?? "Couldn't save the landed cost.");
        setDraft(initial);
        return;
      }
      toast.success(`Landed cost saved for ${sku}.`);
      router.refresh();
    });
  }

  return (
    <div className="relative w-20 shrink-0">
      <span className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-xs text-[#9a9a9a]">
        $
      </span>
      <input
        type="number"
        min={0}
        step="0.01"
        inputMode="decimal"
        value={draft}
        placeholder={fallback !== null ? fallback.toFixed(2) : "0.00"}
        disabled={isPending}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setDraft(initial);
        }}
        className="h-7 w-full rounded-md border border-[#e3e3e3] bg-white pl-4 pr-1.5 text-right text-xs tabular-nums text-[#262626] outline-none focus:ring-2 focus:ring-[#D49700]/30 disabled:opacity-50"
        aria-label={`Landed cost for ${sku}`}
      />
    </div>
  );
}

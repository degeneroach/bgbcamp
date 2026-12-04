"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";

/** From–To date picker for the Revenue page: applies as ?from=…&to=…. */
export function RevenueDateRange({
  channel,
  cur,
  from,
  to,
}: {
  channel: string;
  cur: string | null;
  from: string | null;
  to: string | null;
}) {
  const router = useRouter();
  const [start, setStart] = useState(from ?? "");
  const [end, setEnd] = useState(to ?? "");
  const active = !!from && !!to;

  function apply() {
    if (!start || !end) return;
    const [a, b] = start <= end ? [start, end] : [end, start];
    router.push(
      `/tools/revenue?channel=${channel}${cur ? `&cur=${cur}` : ""}&from=${a}&to=${b}`
    );
  }

  const inputClass =
    "w-[7.5rem] bg-transparent text-xs tabular-nums text-foreground outline-none [color-scheme:light] dark:[color-scheme:dark]";

  return (
    <div
      className={cn(
        "flex w-fit items-center gap-1.5 rounded-lg border px-2 py-1",
        active && "border-primary/50 bg-primary/5"
      )}
    >
      <input
        type="date"
        value={start}
        onChange={(e) => setStart(e.target.value)}
        className={inputClass}
        aria-label="From date"
      />
      <span className="text-xs text-muted-foreground">–</span>
      <input
        type="date"
        value={end}
        onChange={(e) => setEnd(e.target.value)}
        className={inputClass}
        aria-label="To date"
      />
      <button
        type="button"
        onClick={apply}
        disabled={!start || !end}
        className="rounded-md bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground transition-opacity disabled:opacity-40"
      >
        Go
      </button>
    </div>
  );
}

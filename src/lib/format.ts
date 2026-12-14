import { formatDistanceToNowStrict } from "date-fns";

export function timeAgo(date: string | Date): string {
  return `${formatDistanceToNowStrict(new Date(date), { addSuffix: true })}`;
}

// Today's calendar date (YYYY-MM-DD) in the team's timezone, optionally
// shifted by whole days. Server components must use this instead of
// new Date().toISOString() — Vercel runs in UTC, so the ISO date flips to
// tomorrow at 4pm Vancouver time and "due today" turns into "overdue".
export function teamToday(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400000);
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Vancouver",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

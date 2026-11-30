"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Home,
  CheckSquare,
  CalendarDays,
  MessageSquare,
  LayoutGrid,
  Activity,
  CalendarRange,
  Search,
  Calculator,
  Receipt,
  ListOrdered,
  NotebookText,
  Inbox,
  LineChart,
  Percent,
  ScrollText,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

// Phone navigation: a fixed bottom tab bar (thumb reach) replacing the old
// scrolling link row. "More" opens a sheet with everything else, including
// the full Tools list that used to be unreachable on mobile.
export function MobileTabBar({
  showDext = false,
  showRevenue = false,
}: {
  showDext?: boolean;
  showRevenue?: boolean;
}) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);

  const tabs = [
    { href: "/", label: "Home", icon: Home, exact: true },
    { href: "/my-tasks", label: "Tasks", icon: CheckSquare },
    { href: "/calendar", label: "Calendar", icon: CalendarDays },
    { href: "/board", label: "Messages", icon: MessageSquare },
  ];

  const moreLinks = [
    { href: "/activity", label: "Activity", icon: Activity },
    { href: "/activity-calendar", label: "Activity Calendar", icon: CalendarRange },
    { href: "/search", label: "Search", icon: Search },
    { href: "/changelog", label: "Changelog", icon: ScrollText },
  ];

  const toolLinks = [
    ...(showRevenue
      ? [
          { href: "/tools/revenue", label: "Revenue", icon: LineChart },
          { href: "/tools/contribution", label: "Contribution", icon: Percent },
        ]
      : []),
    { href: "/tools/amazon-margins", label: "Amazon Margins", icon: Calculator },
    { href: "/tools/golf-town", label: "Golf Town Invoice", icon: Receipt },
    { href: "/tools/golf-town-queue", label: "Golf Town Queue", icon: ListOrdered },
    { href: "/tools/wiki", label: "SOP Wiki", icon: NotebookText },
    ...(showDext ? [{ href: "/tools/dext", label: "Dext Drop", icon: Inbox }] : []),
  ];

  const moreActive =
    pathname.startsWith("/tools") ||
    pathname.startsWith("/activity") ||
    pathname.startsWith("/search") ||
    pathname.startsWith("/changelog");

  const sheetLink = (link: { href: string; label: string; icon: typeof Home }) => (
    <Link
      key={link.href}
      href={link.href}
      onClick={() => setMoreOpen(false)}
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium",
        pathname.startsWith(link.href)
          ? "bg-accent text-primary"
          : "text-foreground hover:bg-muted"
      )}
    >
      <link.icon className="h-4.5 w-4.5 text-muted-foreground" />
      {link.label}
    </Link>
  );

  return (
    <div className="md:hidden print:hidden">
      {/* More sheet */}
      {moreOpen && (
        <>
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMoreOpen(false)}
            className="fixed inset-0 z-40 bg-black/40"
          />
          <div className="fixed inset-x-0 bottom-0 z-50 max-h-[75vh] overflow-y-auto rounded-t-2xl border-t bg-card pb-[calc(4.5rem+env(safe-area-inset-bottom))] shadow-2xl">
            <div className="sticky top-0 flex items-center justify-between border-b bg-card px-4 py-3">
              <span className="text-sm font-semibold">More</span>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="Close"
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-col gap-0.5 p-2">
              {moreLinks.map(sheetLink)}
              <p className="mt-2 px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Tools
              </p>
              {toolLinks.map(sheetLink)}
            </div>
          </div>
        </>
      )}

      {/* Bottom tab bar */}
      <nav className="fixed inset-x-0 bottom-0 z-50 border-t border-[#33402a]/10 bg-[#eef1e9]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur dark:border-white/10 dark:bg-[#0d1320]/95">
        <div className="mx-auto flex h-14 max-w-md items-stretch">
          {tabs.map((tab) => {
            const active = tab.exact
              ? pathname === tab.href
              : pathname.startsWith(tab.href) ||
                (tab.href === "/my-tasks" && pathname.startsWith("/projects"));
            return (
              <Link
                key={tab.href}
                href={tab.href}
                onClick={() => setMoreOpen(false)}
                className={cn(
                  "flex flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-medium",
                  active && !moreOpen ? "text-primary" : "text-muted-foreground"
                )}
              >
                <tab.icon className="h-5 w-5" />
                {tab.label}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            className={cn(
              "flex flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-medium",
              moreOpen || moreActive ? "text-primary" : "text-muted-foreground"
            )}
          >
            <LayoutGrid className="h-5 w-5" />
            More
          </button>
        </div>
      </nav>
    </div>
  );
}

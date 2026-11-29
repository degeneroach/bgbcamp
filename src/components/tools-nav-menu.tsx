"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, Wrench, Calculator, NotebookText, Receipt, ListOrdered, Inbox, LineChart, Percent } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

// "Tools" nav entry: a dropdown of internal utilities. First tool: the
// Amazon Margins calculator.
export function ToolsNavMenu({
  showDext = false,
  showRevenue = false,
}: {
  showDext?: boolean;
  showRevenue?: boolean;
}) {
  const pathname = usePathname();
  const active = pathname.startsWith("/tools");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "group flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors outline-none",
          active
            ? "bg-accent text-primary"
            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
        )}
      >
        <Wrench className="h-4 w-4" />
        Tools
        <ChevronDown className="h-3.5 w-3.5 transition-transform duration-150 group-aria-expanded:rotate-180" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        {showRevenue && (
          <DropdownMenuItem render={<Link href="/tools/revenue" />} className="h-10 gap-2.5">
            <LineChart className="h-4 w-4" />
            Revenue
          </DropdownMenuItem>
        )}
        {showRevenue && (
          <DropdownMenuItem render={<Link href="/tools/contribution" />} className="h-10 gap-2.5">
            <Percent className="h-4 w-4" />
            Contribution
          </DropdownMenuItem>
        )}
        <DropdownMenuItem render={<Link href="/tools/amazon-margins" />} className="h-10 gap-2.5">
          <Calculator className="h-4 w-4" />
          Amazon Margins
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link href="/tools/golf-town" />} className="h-10 gap-2.5">
          <Receipt className="h-4 w-4" />
          Golf Town Invoice
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link href="/tools/golf-town-queue" />} className="h-10 gap-2.5">
          <ListOrdered className="h-4 w-4" />
          Golf Town Queue
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link href="/tools/wiki" />} className="h-10 gap-2.5">
          <NotebookText className="h-4 w-4" />
          SOP Wiki
        </DropdownMenuItem>
        {showDext && (
          <DropdownMenuItem render={<Link href="/tools/dext" />} className="h-10 gap-2.5">
            <Inbox className="h-4 w-4" />
            Dext Drop
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

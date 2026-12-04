// Team-facing changelog rendered at /changelog (linked from the footer).
// Newest first. Keep entries high-level — what changed for the team, not
// commit noise.

export interface ChangelogEntry {
  date: string; // YYYY-MM-DD
  title: string;
  items: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    date: "2026-12-04",
    title: "Revenue: custom date range",
    items: [
      "Pick any From–To date range on the Revenue page and hit Go — the charts, totals, and day breakdowns follow it.",
      "Hover tooltips on the first and last bars no longer get cut off at the chart's edge.",
    ],
  },
  {
    date: "2026-12-03",
    title: "Revenue: MTD & YTD",
    items: [
      "The Revenue range picker gained Month-to-Date and Year-to-Date — MTD shows each day since the 1st, YTD shows each month since January 1st.",
    ],
  },
  {
    date: "2026-11-30",
    title: "Mobile overhaul",
    items: [
      "On phones there's now a bottom tab bar — Home, Tasks, Calendar, Messages, and a More sheet with everything else (Activity, Search, Changelog, and all the Tools).",
      "Pages got a mobile pass: project headers no longer overlap, project tabs swipe sideways, the Calendar shows the month grid first, and edit/share/delete buttons that only appeared on hover are now always visible on touch screens.",
    ],
  },
  {
    date: "2026-11-29",
    title: "Contribution dashboard (admin)",
    items: [
      "Tools → Contribution: Titan-style CM1/CM2/CM3 for NONNA from real Amazon settlement data — gross → refunds & promos → net revenue → COGS → Amazon fees, with Today/Yesterday/This month/Last month cards and a per-product table. Lights up once the Amazon keys are in Vercel.",
      "Revenue page: cycle between All channels / Shopify / Amazon.",
    ],
  },
  {
    date: "2026-10-27",
    title: "Multi-currency margins",
    items: [
      "Amazon Margins now follows the marketplace's currency (UK → £, DE → €, JP → ¥…): prices and fees in that currency, landed costs enterable in CAD/USD and converted at live ECB daily rates for a true margin, plus a Show-in switch on Results to read profit in £, USD, or CAD.",
    ],
  },
  {
    date: "2026-10-22",
    title: "Project access control",
    items: [
      "Projects are now private to their members: if you're not on a project's member list (Project → Settings → Members), it's hidden from your dashboard, favorites, search, calendars, activity, and direct links. Admins see everything.",
    ],
  },
  {
    date: "2026-10-22",
    title: "Revenue dashboard (admin)",
    items: [
      "Tools → Revenue: today's NONNA Shopify sales at a glance — revenue, orders, vs yesterday, and a 14-day chart. Admin-only.",
      "An Amazon tile is ready and waiting for SP-API approval.",
    ],
  },
  {
    date: "2026-10-21",
    title: "Pink Theme ❄️",
    items: [
      "A third theme in Edit profile → theme switcher: cotton-candy pink with falling snow (and a few pink snowflakes) drifting behind the page.",
    ],
  },
  {
    date: "2026-10-21",
    title: "Live activity ticker",
    items: [
      "The Dashboard now has a live strip above your projects: the last 10 things that happened anywhere in BGBCamp (comments, tasks, posts…), each with who, what, and how long ago. Click a chip to jump straight to it.",
      "It refreshes itself — new activity appears without reloading the page.",
    ],
  },
  {
    date: "2026-10-20",
    title: "Groups within task lists",
    items: [
      "Add labeled groups inside any task list (e.g. a “Website Edits” group in a Black Friday list) with “+ Add group” at the bottom of the list.",
      "Drag tasks into a group, between groups, or back out — hover a group's name to rename or delete it (deleting keeps the tasks).",
    ],
  },
  {
    date: "2026-10-16",
    title: "Changelog",
    items: ["This page — every notable BGBCamp update, newest first, linked from the footer."],
  },
  {
    date: "2026-10-15",
    title: "Recurring tasks & fixes",
    items: [
      "Recurring tasks: schedule weekly or monthly repeating tasks per project (🔁 Recurring on the task board) — they create themselves with assignees, due date, and a push notification.",
      "Due date picker no longer un-sets dates on a double click, and closes once you pick a day.",
    ],
  },
  {
    date: "2026-10-08",
    title: "Mentions everywhere",
    items: [
      "@mentions now work in Message Board posts (not just comments), with bell + push notifications.",
      "Quote any task comment from its ⋯ menu — WhatsApp-style quoted replies.",
    ],
  },
  {
    date: "2026-09-08",
    title: "Golf Town portal & billing",
    items: [
      "Golf Town order portal at /golftown: Matt signs in, submits and tracks print orders himself.",
      "Order emails: internal notifications, order-received confirmations, and ready-for-pickup notices.",
      "Queue billing: Invoiced / Paid checkboxes, invoice pay link for Golf Town, Ready For Pick-Up and Payment Required sections, Finished Orders archive.",
      "Dext Drop: drag invoices into two boxes and they email straight into each company's Dext.",
      "Queue activity (orders added, statuses checked) shows on the Activity Timeline and Calendar.",
    ],
  },
  {
    date: "2026-08-26",
    title: "Golf Town queue & work orders",
    items: [
      "Golf Town Queue: drag-to-reorder print jobs with artwork, date pills, and progress checkboxes.",
      "Printable one-page work order sheet per job.",
      "Golf Town Invoice calculator with per-dozen pricing.",
      "Company calendar in the top nav: every task due date plus company-wide events with Google Calendar invites.",
      "Daily rotating welcome message in the header.",
    ],
  },
  {
    date: "2026-08-20",
    title: "Editor & wiki upgrades",
    items: [
      "Markdown paste converts into real formatting — tables included.",
      "Big videos compress in your browser before upload.",
      "SOP Wiki: business sections, drag-to-organize docs, share links, PDF export, focus mode, and a cleaner reading layout.",
      "Google Drive links render as labeled chips with Docs/Sheets icons.",
      "Task board: drag-and-drop tasks, due dates and wrapped titles on cards.",
    ],
  },
  {
    date: "2026-08-01",
    title: "Dark mode, boosts & notifications",
    items: [
      "Per-person dark mode with the neon look.",
      "Boosts (emoji reactions) on tasks and comments, with their own bell.",
      "Browser push notifications for mentions and assignments.",
      "My Tasks, Activity Timeline, and the contribution-style Activity Calendar.",
      "Message Board with Announcement / SOP / Education / Resources / Promotions tags.",
    ],
  },
  {
    date: "2026-07-06",
    title: "BGBCamp launches",
    items: [
      "Projects, task lists, tasks, comments, @mentions, image and file attachments.",
      "Magic-link sign-in for the team.",
    ],
  },
];

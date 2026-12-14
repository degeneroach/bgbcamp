# BGBCamp bug & security audit — final checklist

Branch: `audit/bugfix-pass` (from master bf54dc6). Run: 2026-12-14. **Nothing pushed, merged, or deployed. Nothing written to the hosted database.**

## Ground rules observed
- No Supabase CLI / Docker on this machine → **no local database**. The hosted DB was
  treated as live: read-only. Write journeys were verified by code tracing, not by
  executing writes. Sign-in used the existing admin-OTP method for mitch@ezvape.com
  (reads only).
- No test framework in the repo → no tests added; verification = typecheck/lint/build
  + re-walking pages read-only.
- No secrets printed, committed, or edited. No emails/notifications sent.

## Baseline (recorded before any change, at bf54dc6)
- `git status`: clean, on master.
- `npm run build`: ✓ compiles, types pass.
- `npm run lint`: **17 errors, 5 warnings — pre-existing** (React-compiler rules:
  set-state-in-effect in comment-form, daily-greeting, global-search, golf-town-queue,
  image-lightbox, pink-snow; memoization-skipped in contribution-calendar; refs-in-render
  in image-lightbox; reassign-after-render in recent-activity-card; unescaped `'` in
  tools/dext; unused vars). Left as-is: out of scope unless a real bug is behind them.
- Tests: none exist.

## Journey coverage status
| # | Journey | Status |
|---|---------|--------|
| 1 | Sign in / out / redirect when logged out | code read + walked (login worked post-changes) |
| 2 | Projects: settings/archive/members | code traced; access checks added; pages walked read-only |
| 3 | Tasks: create/edit/assign/complete/delete; My Tasks | code traced; access sweep applied; task page + My Tasks walked |
| 4 | Message board + comments | walked read-only — renders correctly through new sanitizer |
| 5 | Activity feed | code read (grouping lib, org/project scoping); dashboard walked |
| 6 | Search (Ctrl K) | injection found & fixed; verified via API (comma query clean, normal query returns results) |
| 7 | Tools: SOP wiki | walked read-only — docs render |
| 8 | Amazon Margins math | dedicated math audit (agent) + fixes; page walked, new headers visible |
| 9 | Calendar | timezone fix; walked — December 2026 renders with events |
| 10 | Crons (recurring tasks, weekly digest) | code traced — were never running (see FIXED #4) |
| 11 | Golf Town portal | code traced (edit fence OK); token design flagged (HOLD) |

## Findings

### FIXED (committed on audit/bugfix-pass, one commit each)
1. **UTC off-by-one for Overdue/Due today** — My Tasks, People, person page computed
   "today" from the server's UTC clock; from 4pm Vancouver, due-today tasks showed as
   Overdue (and People overdue counts inflated). Calendar default month flipped early.
   Fixed with `teamToday()` (America/Vancouver) in `src/lib/format.ts`. Commit 53d23be.
2. **Amazon margins math** — referral fee ignored the shipping charge (Amazon charges it
   on price+shipping); dim-weight applied to items ≤1 lb (it only applies above 1 lb);
   saved rows silently showed profit with a $0 FBA fee (now amber-flagged); "Total cost"
   line mixed Amazon fees with own costs (now "Your costs"); Profit/Margin table headers
   now say they're after VAT + TACOS; deleteMarginCalc wasn't org-scoped. Commit a11d760.
3. **Stored-HTML XSS defense** — rich text was sanitized only when saved, not when
   rendered; any HTML that reached the DB by another route would run in everyone's
   browser. `RichTextContent` now sanitizes at render too (defense in depth). fcdbcaa.
4. **Crons never ran** — the middleware redirected Vercel Cron's requests to the login
   page, so recurring tasks and the weekly digest never fired; and if CRON_SECRET was
   unset the handlers would have accepted ANY caller. Now `/api/cron/` bypasses the
   session redirect and the handlers fail closed (401 without a correct secret). 1a854ea.
5. **Server actions didn't enforce project access** — a member removed from (or never on)
   a private project could still create/edit/move/delete its tasks, lists, groups,
   comments, files, and recurring templates by calling the actions directly; could add
   themselves to any project (addProjectMember had no auth at all; the notifications
   toggle upsert-created a membership row); could delete ANY file in storage via
   deleteTaskImage/deleteTaskFile (storage object was removed before/without checking the
   DB row, using a client-sent path); could move tasks across projects via reorderTasks;
   image/file URLs weren't validated (render into img/iframe). All task/project actions
   now resolve the entity's real project from the DB and check access via
   `projectAccessError()` (lib/projects.ts). Commit 2ad9ea5.
6. **Two silent no-op admin actions** — renameOrganization let a plain member "rename"
   (RLS blocked it but the UI reported success); setWeeklyDigest (admin toggle for a
   teammate's Monday digest) never persisted because profiles RLS only allows self-updates
   — it now verifies the target is a teammate and writes via the service role. f999fa1.
7. **Search filter injection** — the people search interpolated the raw query into a
   PostgREST `.or()` filter; "golf, balls" broke the filter (people results silently
   vanished) and crafted input could widen it. Now a quoted, escaped literal. 8e2049d.

### HOLD FOR MITCH (prepared, NOT applied — his decision)
1. **Open signup** — anyone with any email can mint an account via the magic-link form
   (`signInWithOtp` creates users by default) and then create an organization via
   /onboarding (the org row inserts; the membership insert then fails under RLS, so they
   hit a dead end — but junk users/orgs accumulate in the production DB, and it's one
   policy mistake away from worse). Prepared: `audit-patches/close-open-signup.patch`
   (one-line `shouldCreateUser: false`). Pairs with migration item below that drops the
   public org-INSERT policy. NOTE: after applying, new teammates MUST be invited from
   People → Invite before they can sign in (that flow already provisions accounts).
2. **Database hardening migration** — `supabase/migrations/0040_security_hardening.sql`,
   written and reviewed, NOT run. The anon key ships to every browser, so RLS is the only
   real lock against direct API calls. Covers: project-level privacy for the task family
   (today ANY org member can read/write ALL projects' tasks via direct REST, bypassing
   the app); anonymous internet can LIST + download every storage bucket via the API
   (incl. customer artwork and attachments); authorship spoofing (author/actor/uploader
   not tied to the signed-in user); notifications forgeable as any teammate; admins can
   self-promote to owner; any authenticated stranger can read all profiles (names,
   emails); public org creation. Run once in Supabase SQL editor when approved.
3. **Golf Town portal token** — the customer edit link is a non-expiring HMAC token;
   anyone who ever gets a link can edit that order forever. Needs a design decision
   (expiry? revocation?). Not touched.
4. **Storage buckets stay public for direct URLs** — the migration closes API listing,
   but files remain fetchable by exact URL (that's how the app renders them today).
   Phase 2 would be private buckets + signed URLs: an app change, left for later.

### SUSPECTED / UNCONFIRMED (report-only)
- **CRON_SECRET may not be set in Vercel.** With fix #4, crons 401 until it is set
  (Vercel sends it automatically once the env var exists). Action for Mitch in report.
- Existing `task_files.url` rows predate the new validation (rendered into an iframe);
  spot-checked rows looked like legit Supabase URLs, but old rows weren't all audited.
- `PUBLIC_PATHS` uses startsWith, so `/golftownXYZ` would skip auth — no such route
  exists today; harmless until someone adds one.
- Multi-org users: current-user.ts binds to the oldest membership; fine while BGBCamp
  is single-org.

### OUT OF SCOPE (noted, untouched)
- Pre-existing lint errors (17/5) listed above — several are React-correctness smells
  worth a cleanup pass some day.
- Performance, accessibility, styling, refactoring (per brief).

## Verification run
- Build ✓ at every commit; final `npm run build` + `npm run lint` after last commit
  (lint unchanged from baseline: same 17 errors / 5 warnings, none new).
- Read-only walk post-changes: login, dashboard, message board (rich text through new
  sanitizer: posts/comments/mentions/links intact), project page, task page (5 images
  render), My Tasks, calendar (Dec 2026 + events), SOP wiki doc, Amazon margins (new
  Profit*/Margin* headers + saved rows), search API (comma-safe, results correct).

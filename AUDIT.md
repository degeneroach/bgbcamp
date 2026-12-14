# BGBCamp bug & security audit — working checklist

Branch: `audit/bugfix-pass` (from master bf54dc6). Run started 2026-12-14.

## Ground rules observed
- No Supabase CLI / Docker on this machine → **no local database**. The hosted DB is
  treated as live: read-only. Write journeys are verified by code tracing, not by
  executing writes. Sign-in uses the existing admin-OTP method for mitch@ezvape.com
  (reads only).
- No test framework in the repo → no tests added; verification = typecheck/lint/build
  + re-walking pages read-only.
- Nothing pushed, deployed, or written to the hosted database.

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
| 1 | Sign in / out / redirect when logged out | code read (login, callback, proxy.ts); read-only walk pending |
| 2 | Projects: create/edit/favorite/delete | code trace pending (writes not executed — live DB) |
| 3 | Tasks: create/edit/assign/due/complete/delete; My Tasks | code trace in progress; timezone bug found & fixed |
| 4 | Message board + comments | code trace pending |
| 5 | Activity feed correctness | pending |
| 6 | Search (Ctrl K) | injection audit running; walk pending |
| 7 | Tools: SOPs | pending |
| 8 | Amazon Margins math | agent audit running |
| + | Revenue/Contribution (admin tools) | added to list — in scope as app areas |
| + | Golf Town invoice/queue (public route group!) | auth audit running |

## Findings

### FIXED
1. **UTC off-by-one for Overdue/Due today** — My Tasks, People, person page computed
   "today" from the server's UTC clock; from 4pm Vancouver, due-today tasks showed as
   Overdue (and People overdue counts inflated). Calendar default month flipped early.
   Fixed with `teamToday()` (America/Vancouver) in `src/lib/format.ts`. Commit 53d23be.

### HOLD FOR MITCH (not applied / applied only as prepared change — see report)
1. **Open signup**: `sendMagicLink` uses `signInWithOtp` without `shouldCreateUser:false`
   (`src/app/login/actions.ts:22`), and `/onboarding` lets any signed-in stranger create
   their own organization in the production DB (`src/app/onboarding/actions.ts`).
   Anyone with any email can make an account + org. They see no team data unless RLS
   also slips — but it's abuse surface and one policy mistake from a breach.
   Recommended: `shouldCreateUser: false` + disable self-serve org creation.
   DECISION NEEDED (changes sign-in behavior; new teammates would need pre-invites).

### SUSPECTED / UNCONFIRMED
- (collecting)

### OUT OF SCOPE (noted, untouched)
- Pre-existing lint errors listed above (several are React-correctness smells worth a
  cleanup pass some day).

## Areas still to do
- Agent reports: RLS/migrations, server-action auth, XSS/injection, margins math (4 running).
- Double-submit protection on create forms; orphaned rows on delete; silent failures.
- Activity feed once/right-project/right-order check.
- Read-only browser walk of all journeys.
- Final full build/lint re-run.

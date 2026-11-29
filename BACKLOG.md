# Tournament Builder — Backlog

_Last updated: November 28, 2026_

**Status:** Public beta; no currently confirmed release-blocking defect.  
**Live site:** https://cosvolleyball.github.io/tournament_builder/  
**Repository:** https://github.com/cosvolleyball/tournament_builder (branch: `master`)

This file is the source of truth for remaining work. When something is completed, update this file in the same change so a future conversation or contributor can pick up where we left off.

## Verification status

- [x] **Live Supabase database integration testing (November 15, 2026).** All 12 double-elimination scenarios passed: 5/8/14/16 teams, structural byes, lower-finalist wins with/without reset, undefeated champion, winner/loser routing, owner corrections, blocked downstream corrections, reset removal/recreation and independent custom divisions. Primary fixtures exercised 747 pool scores and 238 playoff matches. All fixtures rolled back.
- [x] **Live database authorization testing (November 15, 2026).** Actual `anon` / `authenticated` roles with two synthetic Auth identities verified draft privacy, organizer ownership isolation, public overwrite protection and restricted RPCs. An additional 91 permission/scoring checks passed, including all 11 tables, malformed inputs, pool overrides/caps and best-of-1/3/5 deciding sets. This tests database roles/claims, not actual organizer login sessions.
- [x] **Anonymous HTTP integration/concurrency (November 15, 2026).** Draft fixture hidden in seven populated application tables; draft scoring rejected. Racing two pool submissions and two playoff submissions each produced exactly one success and one rejection with the accepted score preserved. Disposable committed tournament and synthetic Auth identity deleted; cleanup verified.
- [x] **Live wildcard data parity (November 15, 2026).** 26 live RPC scores from 5/5/4 pools were read into the real frontend ranking functions; top two plus two third-place wildcards produced the expected eight qualifiers. Live bracket creation enforced zero first-round byes. Ranking is frontend-calculated; there is no separate SQL standings algorithm.
- [x] **Authenticated browser integration (November 15, 2026).** Real organizer sign-in, draft creation, adding a custom division, authenticated reload, publishing/start, seven pool results, split-set standings, owner pool correction, independent pool-only finalization, no-bye double-elimination generation, six playoff results, winner-changing correction with both routes updated, champion display, logout/home redirect, back navigation and public read-only completed bracket all passed. Only a new disposable tournament was changed; parent/divisions/matches deleted and absence verified. No site-origin console errors observed. Two-owner isolation was exercised via live database roles; a second real browser identity and time-based token expiry were not exercised.

The requested database integration and authorization checks are complete; no new confirmed defect requires a fix. Extended second-browser/token-expiry testing remains outside the verified coverage, not a claimed pass.

Reusable checks, exact scope, cleanup and security-advisor notes: [tests/integration/README.md](tests/integration/README.md). No new features or application/schema changes were made.

## Next: organizer controls and public score progression

- [ ] **Reconcile the interrupted development session and verify the current release.** PR #7 (manual pool lineup adjustments) is already merged; its PR reports 45 passing tests and mobile/desktop fixture checks. Confirm GitHub Pages deployment and live behavior, identify any remaining work from the interrupted Work session, and complete only outstanding implementation or verification. Do not assume the feature needs rebuilding. Keep feature work on separate branches and merge only after validation.
- [ ] **Restrict organizer pool review to the owning organizer.** The current playoff view shows the "Organizer pool review" card and provisional bracket information outside the owner-only editing controls. Public visitors should see live pool standings, but not organizer review, provisional qualification/assignments, or editable seeding controls. Before finalization show a waiting-for-organizer message; after finalization display the actual approved playoff seeds per bracket (not initial team seeds or recomputed provisional rankings) and published brackets, read-only except for otherwise eligible score entry. For pool-only events show final standings instead. Verify public link, signed-in non-owner, and owner views; do not expose unpublished data through new read paths.
- [ ] **Gate public pool score entry by round completion; organizer override.** Proposed default: independently within each pool in the selected competition division, public users may submit a scheduled match only after all matches in earlier rounds are complete (first round is immediately eligible when pool play is open). Consider whether the organizer prefers a division-wide barrier before implementing; do not block unrelated divisions. Unlock automatically after the last required score is accepted; show the blocking round and a clear explanation on locked matches. Owning organizers can enter out-of-order scores when necessary, while normal scoring, ownership, stage, and completed-result protections still apply. A signed-in non-owner must not receive an override. Enforce in the Supabase score submission RPC as well as the UI, including concurrent submissions and stale clients; test both roles, split sets, uneven/odd-sized pools, existing completed scores and independent divisions.
- [ ] **Design and validate public playoff round gating.** Proposed: for single elimination, require completion of earlier rounds within the same playoff bracket, counting resolved byes/forfeits appropriately. For double elimination, define a phase/dependency-aware progression rule (upper and lower bracket stages, structural byes, forfeits, grand final and optional reset) before implementation; avoid requiring all matches sharing a numeric round across both sides to finish or introducing circular waits. Keep brackets/divisions independent, preserve automatic winner/loser routing, and allow the owning organizer to bypass round-order gates only for valid, populated, otherwise scoreable matches. Preserve public overwrite restrictions and existing downstream correction safeguards. Enforce any chosen public gating in UI and Supabase RPCs. Test odd/non-power-of-two brackets, both grand-final modes, phase progress, delayed matches, and organizer exceptions.

## Later: product features

- [ ] Self-service organizer account registration (currently manual Supabase Auth creation).
- [ ] Public team registration and organizer management of registrations/divisions/capacity.
- [ ] Manual entry-fee payment tracking (no payment processing required).
- [ ] Multiple organizers collaborating on one tournament.
- [ ] Audit logs for score edits and important organizer actions.
- [ ] Optional email notifications (registration and tournament updates).

## Monitor (no active fix)

- **Auth configuration advisory (November 15, 2026):** Supabase reports leaked-password protection disabled. No authorization bypass was found; no settings changed. Review availability/enablement when configuring organizer Auth. [Supabase guidance](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).

- **Score submission responsiveness:** Previously intermittent slow/closing score modal; not reproduced recently. Investigate only if the issue returns with reproducible steps.
- **Performance and usability:** Respond to real beta-tester reports rather than making speculative changes.
- **Physical-device mobile usability:** Automated Chromium viewport testing passed at phone/tablet/desktop widths; observe actual phone feedback and address reproduced problems rather than requiring a manual QA marathon.
- **Very large tournaments / pagination:** [PR #1](https://github.com/cosvolleyball/tournament_builder/pull/1) was merged and deployed, and automated tests passed (37/37 total tests on QA branch). Deliberately defer creating a >1,000-row live tournament or requesting manual verification; revisit only if real user feedback shows a need.

## Already completed / verified

- [x] Organizers can review, adjust, and reset pool assignments during tournament or division setup. Round-robin fixtures use the reviewed lineups.

- [x] The tournament and division wizard preserves form entries while the pool count is cleared or replaced. The pool preview resumes when the count is valid.

- [x] **Find my team.** The tournament detail page lists teams in the selected division and shows the next assigned pool or playoff opponent and the last five results in schedule order. Set scores appear from the selected team’s perspective.

- [x] **Tournament load and standings performance (November 28, 2026).** Pool and playoff match pages include their set scores in the same read. The pool schedule and standings share a score index. In a local 64-team round-robin fixture with 2,016 matches and 4,032 set scores, median standings calculation time across nine measured runs fell from 66 ms to 6 ms with identical rankings. These are calculation times, not full page loads. Both site fonts are served with the app. The production anonymous API accepted the embedded score reads; populated tournament behavior was tested with fixtures.

- [x] **November 15, 2026 regression checks:** 42/42 Vitest tests and production-configured TypeScript/Vite build passed; `npm audit --omit=dev` reported zero vulnerabilities. Read-only advisor/function-grant audit confirmed intentional public scoring and blocked internal/event-trigger execution.

- [x] **Mobile browser smoke QA (November 14, 2026):** [GitHub Actions run](https://github.com/cosvolleyball/tournament_builder/actions/runs/43658368582) passed all 7 automated scenarios (360/390/768/1280px homepage and sign-in; 360/390/768px local demo create/publish/score dialog plus double-elimination bracket scrolling), no console JavaScript errors or global horizontal overflow. Added reusable manual GitHub Actions test workflow. Does not cover real-device touch ergonomics or production authenticated tournament data.
- [x] **Wildcard/tiebreaker rules approved (November 14, 2026).** Organizer accepted pool finishing position, set-win percentage, point ratio, average point differential, and initial seed for cross-pool ranking; exactly two teams tied within a pool use head-to-head. Five additional score-based regression tests are saved in [PR #2](https://github.com/cosvolleyball/tournament_builder/pull/2); [GitHub QA run](https://github.com/cosvolleyball/tournament_builder/actions/runs/43656184851) passed **42/42 tests** and a production build. **Live score-data / qualifier / no-bye bracket parity verified November 15, 2026; see verification above.**
- [x] Deployed public beta on GitHub Pages with organizer login, public tournament directory, custom divisions, pool scoring, single/double elimination, customizable scoring, and wildcards.
- [x] Existing GitHub CI test suite and production build succeeded (32/32 tests in the latest inspected deployment run, October 31, 2026).
- [x] Additional independent tests of tournament logic and bracket-routing simulations were reported as passed on November 14, 2026. These tests were **not** added to the repository's permanent test suite.
- [x] Read-only Supabase permission audit: RLS enabled on 11 audited tables; no direct anonymous table-write grants.
- [x] Security hardening verified in Supabase: anonymous execution of the RLS event-trigger function blocked; public playoff scoring retained; explicit draft guard present.
- [x] GitHub Actions Supabase activity check running successfully.
- [x] November 14, 2026: PR #1 merged and GitHub Pages deployment succeeded; paginated pool/playoff fixture and score reads are live.
- [x] November 14, 2026: 95,294 additional local checks passed for round-robin schedules, seeds, byes, playoff qualification, volleyball scoring/series completion and division data independence. These checks were run against the checked-out TypeScript logic, not live Supabase RPCs.
- [x] November 14, 2026: isolated GitHub QA branch built successfully and passed 37/37 Vitest tests (five new pagination tests); [CI run](https://github.com/cosvolleyball/tournament_builder/actions/runs/43654818036).
- [x] November 14, 2026: read-only live anonymous Supabase smoke test: queries to 11 tables succeeded; no draft rows exposed. **No public tournaments or matches were visible**, so real-data visibility and owner-isolation authorization remain unverified; [CI run](https://github.com/cosvolleyball/tournament_builder/actions/runs/43655063516).

## Working notes

- Frontend: React, TypeScript, Vite; backend: Supabase; deployment: GitHub Pages.
- `npm run test` runs Vitest; `npm run build` type-checks and builds.
- Existing repo unit tests do **not** prove live Supabase RPC behavior, RLS enforcement as separate users, or mobile usability.
- The security-hardening SQL was applied to production Supabase after the October 31 deployment and should be preserved in future schema/migration work.
- The repository's starter `supabase/schema.sql` does not reconstruct the newer production database migrations. Before introducing database changes, version the effective migrations and test them against an isolated Supabase database.
- Avoid treating monitoring items as confirmed bugs without new evidence.

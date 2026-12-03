# Tournament Builder · Phase 3 security and privacy handoff

## Release state

**Released and verified.** The owner approved [PR #17](https://github.com/cosvolleyball/tournament_builder/pull/17) at `b37da19`. The production branch `master` now points to [`fd3a191`](https://github.com/cosvolleyball/tournament_builder/commit/fd3a191e1f475d4a63411f55a023de6b49126b2a). Its tree matches the reviewed candidate. [Successful Pages deployment](https://github.com/cosvolleyball/tournament_builder/actions/runs/47061567511)

The served HTML and application JavaScript matched a local rebuild using the public production configuration. A fresh anonymous WebKit session loaded the published tournament directory, opened a published tournament and displayed the organizer sign-in form. No production login or score write was exercised. Authenticated workflow tests ran earlier in isolation. This release contained frontend and dependency changes only. No Tournament Builder database migration or Auth change was needed. Phase 2 manual production testing passed before release.

| Severity | Finding and disposition |
| --- | --- |
| Medium | A delayed organizer operation could navigate to the former organizer’s division, publish its feedback or refresh an old workspace after logout or account replacement. Mutation handlers now capture the workspace version before the first await. A changed identity invalidates navigation, refresh, warning, success and busy-state updates. |
| Development dependencies | The full npm audit flagged five packages in the Wrangler/Miniflare development chain, including upstream high-severity findings in undici and ws. The production dependency audit was clean before changes. Same-major fixes for undici 7.30.1 and ws 8.23.0 yielded zero reported advisory findings in the complete lockfile. Revisit overrides when upstream pins patched versions. |
| Configuration gap | Compromised-password checks are disabled. The organization is on Free, and the feature requires Pro or above. Email/password is the only enabled login provider, public Auth signups are disabled, and email auto-confirmation is off. Exact private Auth session timeout, password policy and independent production backup inventory were not evidenced. |

## Authorization, rendering and abuse

Read-only hosted policy/grant review and isolated PostgreSQL role tests covered anonymous visitors, a second signed-in organizer and the owner. Draft tournament rows and their children are hidden from other identities. The public directory and published tournament details are intentional. Owner predicates use the authenticated user ID; the selected division belongs to the tournament. Private audit tables have no client grants. Fixtures, score rows and lifecycle RPCs retain Phase 2 transactional protections.

Anyone with a published link may submit the first valid result for an eligible match. Rules, division phase, round order, completed-match protection, organizer exceptions, correction locks and downstream checks remain in force. Public scores are audited. They cannot identify who actually played or whether a plausible score is truthful. No evidence warranted a blanket venue/IP throttle or player-account requirement. Event-scoped eligibility would change the current link-based workflow and requires a product decision. No scoring SQL changed.

React renders user-supplied values through text/attribute handling. No raw HTML rendering path for tournament names, divisions or team names was identified in reviewed application code. The two sites have separate Supabase auth storage keys in one browser origin. An arbitrary same-origin script would have access to both stores. The COS development branch removes its remote runtime SDK. No hosting or storage architecture changed.

## Changes and validation

- `3899a2c` changes `src/main.tsx` and extends `qa/wizard-submission.mjs` to cover a pending organizer save during an account switch. `a3c70eb` updates the development dependency overrides and lockfile. `b37da19` exercises rejected refresh of an expired session and verifies that subsequent browsing is confined to the public directory.
- Fresh dependency installation, 62 tests across 13 files and the production build passed. WebKit ran against the built application with fixture tokens and a locally fulfilled API. Tests covered successful and rejected wizard saves, duplicate submissions, account replacement during a delayed save, expired-token cleanup, and public directory availability. The combined COS test logged both projects into the same browser origin and verified that COS remained signed in after Tournament Builder signed out.
- The existing authorization/scoring SQL suite passed all 91 checks against the isolated Phase 2 schema. It includes anonymous/other-organizer draft reads, owner-write boundaries, invalid/public/owner scoring and correction safeguards. A synthetic custom-format database dump restored into a new database and all 91 checks passed again. No Phase 3 SQL migration is needed.
- Gitleaks scanned 71 locally available commits at the initial checkpoint and found no secret matches. No privileged credential confirmed. GitHub secret values were not inspected. QA workflows use read-only contents, and the deployment workflow grants Pages/OIDC write for its Pages job. Build/test and deployment share the job. Action tags are mutable. Pinning actions or splitting deploy privileges is a separate operational improvement.
- There was no paid plan change, production data export, production attack simulation or use of a live organizer session. A synthetic restore demonstrates the procedure; no owner-managed production restore point was independently verified.

## Pre-release decisions and recovery procedure

1. Separately approve the proposed release, and decide whether to keep link-based scoring as designed. New access codes, accounts and hosting changes require additional approval. The confirmed Phase 2 manual pass remains recorded.
2. Confirm backup owner, last successful restore, retention and encrypted off-site storage. Supabase recommends regular exports on Free. Decide whether the paid compromised-password protection warrants a plan change. [Backup guidance](https://supabase.com/docs/guides/platform/backups) · [Password security](https://supabase.com/docs/guides/auth/password-security)
3. After approval, verify the production branch and reviewed candidate, merge PR #17, and verify the Pages deployment SHA. Confirm the public directory and published link work, and that logout clears the organizer workspace. Coordinate any production write-based verification with the owner.
4. If a client regression appears, redeploy the previous `34a1d1a` Pages revision or revert the approved merge. There is no Tournament Builder database or Auth rollback for this candidate. Update the Master Project Record only after production verification.

## Hosted security advisor dispositions

Each row records one returned advisory instance. The same function can appear once for each execution role. Additional invoker wrappers and grants were reviewed in the catalog.

| Level | Role or object | Finding | Disposition |
| --- | --- | --- | --- |
| INFO | RLS | `private.playoff_score_corrections` | Intentional default-deny. Private records are accessed through authorized routines; no client table grant. |
| INFO | RLS | `private.public_playoff_score_audit` | Intentional default-deny. Private records are accessed through authorized routines; no client table grant. |
| INFO | RLS | `private.public_pool_score_audit` | Intentional default-deny. Private records are accessed through authorized routines; no client table grant. |
| WARN | anon | `public.submit_public_playoff_series(p_match_id uuid, p_scores jsonb)` | Published eligible bracket match, score/phase validation and transactionally recorded first result. |
| WARN | authenticated | `public.correct_playoff_series(p_match_id uuid, p_scores jsonb)` | Owner-only correction, prior result and downstream safeguards. |
| WARN | authenticated | `public.correct_single_elimination_result(p_match_id uuid, p_score_a integer, p_score_b integer)` | Owner-scoped single-elimination correction and downstream guard. |
| WARN | authenticated | `public.finalize_one_competition_division(p_tournament_id uuid, p_division_id uuid, p_assignments jsonb, p_round_rules jsonb, p_require_no_byes boolean)` | Owner must control the tournament; selected division and seed/bracket inputs are validated. |
| WARN | authenticated | `public.submit_public_playoff_series(p_match_id uuid, p_scores jsonb)` | Published eligible bracket match, score/phase validation and transactionally recorded first result. |
| WARN | Auth | Leaked-password protection | Disabled, Free plan. Paid enablement requires owner approval. |

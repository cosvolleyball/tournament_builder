# Tournament Builder · Phase 4 performance and usability

## Release state

**Released and verified.** The owner approved [PR #18](https://github.com/cosvolleyball/tournament_builder/pull/18). Production `master` is at [`52d2d9c`](https://github.com/cosvolleyball/tournament_builder/commit/52d2d9c0a90b4ed38c45394869c5e4cede53162d), whose tree matches the reviewed `perf/phase-4` candidate `ef96124`. [Successful Pages deployment](https://github.com/cosvolleyball/tournament_builder/actions/runs/47184395085)

The served HTML and application JavaScript matched a build of the reviewed source using the public production configuration. Read-only WebKit verification loaded the public directory, a published tournament and the organizer sign-in screen. Organizer actions were exercised in isolated testing. Tournament Builder required no database migration.

| Checkpoint | Change |
| --- | --- |
| `eababd1` | Batch Control Center reads and page tournament data. |
| `d0023dc` | Refresh tournament details after reconnect and improve mobile entry. |
| `14a6461` | Refresh the public directory on reconnect and exercise the mobile wizard. |
| `ef96124` | Recover initial tournament loads after reconnect and validate mobile navigation. |

## Confirmed issues and changes

- Control Center previously reloaded tournament and division metadata for each sibling and issued independent queries for each division. `src/repository.ts` and `src/ControlCenter.tsx` reuse the active tournament identity, load sibling settings once and batch detail reads, with stable pagination and bounded ID groups. In the six-division fixture with five siblings and one page per result, sibling refreshes fell from 45 to 8 requests. With the nine active-division reads included, that is 54 to 17 requests per refresh, roughly 69% fewer. This is request count under a controlled fixture. Larger datasets can use additional pages and filter groups.
- The signed-in tournament list could hit the API row cap, and fetching settings for all tournament IDs created a growing URL and wasted rows. The organizer list now pages the parent records and includes just the first division's pool count and set count. One-page reads fall from two to one. A 1,001-tournament fixture preserves the settings of the final record. Division settings and detail collections now have stable paging. Public directory and match-score paging remain active.
- `src/main.tsx` uses one detail loader for the initial request and subsequent refreshes. It preserves a loaded page during a temporary failure, recovers an initially failed read after reconnect, and skips timer reads while offline or hidden. The public directory also retries on reconnect. Visible detail views keep the 15-second refresh and immediate post-save refresh. Workspace and revision checks still discard stale responses.
- `src/main.tsx` and `src/style.css` improve phone score entry with numeric keyboard hints, stronger dialog text, a viewport-aware dialog and usable touch targets. Wizard controls maintain readable input size and bracket cards have clearer borders and a standard horizontal scrollbar. Existing layout and navigation are preserved. The fixtures cover mobile pool and desktop playoff scoring, corrections and bracket navigation.

## Index and workload review

Read-only hosted advisors returned 24 foreign-key index candidates. The sampled catalog already indexed the leading division, pool and bracket keys used in detail loading. The sample estimated 49 matches, three divisions and 24 teams. Many warnings applied to composite foreign keys with relevant leading-column indexes or to infrequent cascade/cleanup paths. The observed bottleneck was repeated reads at the client. No index or schema change was justified by this review. See [Supabase advisor guidance](https://supabase.com/docs/guides/observability/advisors).

Stable offset pagination addresses API truncation but does not provide a point-in-time snapshot during concurrent edits. Very large tournaments still require rendering every displayed card and fixture. Revisit server summaries or filtered views when a real workload warrants them. No service worker was introduced. Public team registration and Phase 3 operational decisions stay outside this release.

## Validation

- Production build and 64 tests across 13 files passed. Fixture tests assert request counts and organizers' list paging beyond 1,000 rows.
- Focused WebKit tests passed for mobile creation and division setup, duplicate-submit/retry handling, account replacement, expired-session cleanup, pool and playoff Control Center actions, initial read recovery and public-directory recovery. The lifecycle fixture verified tournament-wide activation while preserving already advanced divisions. Browser writes used fixtures.
- No database migration is required. Earlier authorization and transactional validation remain server-side.

## Release procedure and recovery

After explicit approval, verify reviewed SHA and current production base. Merge PR #18 to `master`, check the Pages workflow and confirm the live build, public directory and a published tournament. Coordinate any production score submission test with the owner and a designated test tournament. If a frontend regression appears, revert the production merge or redeploy the previous Pages revision at `fd3a191`. Record actual deployed SHAs and evidence in the Master Project Record after verification.

# Tournament Builder database integrity handoff

Development branch `fix/phase-2-database-integrity` starts at `d9204b4`. Phase 1 is deployed. The Phase 2 website and database release is pending.

## Changes and evidence

One server transaction creates a tournament or appends a draft division, including teams, pools, assignments, bracket plans and the complete round robin. Ownership comes from the authenticated session. Concurrent divisions serialize on their parent. Publish and Start pool play advance eligible divisions across the tournament. The existing finalization and completion functions remain division-specific.

The organizer pool function previously relied on raw table-write permissions. The validated writer now checks ownership under the tournament lock. Public pool submissions and playoff corrections also lock the tournament before the fixture, matching playoff submissions and division finalization. Column grants and draft restrictions preserve organizer settings and whole-tournament deletion while protecting scores, fixture state and lifecycle transitions.

Isolated PostgreSQL tests passed for setup rollback, concurrent divisions, authorization, multi-division progression, the 91-check permission/score matrix and 12 double-elimination scenarios. The 62 Vitest tests, production build, WebKit wizard retry and multi-division activation passed. A forced playoff submission/correction interleaving and final migration rehearsal remain.

## Release and recovery

Apply `supabase/migrations/20261202215444_tournament_integrity.sql` before the new frontend. Merge to master and verify Vite assets and Pages. Then apply `20261202220009_validated_score_writes.sql`, which restricts the old standalone writes. Already-open Phase 1 organizer tabs should reload. Both scoring RPC signatures and public read access are preserved.

If deployment fails before write restrictions, rerun Pages or serve Phase 1 with the additive RPCs present. After write restrictions, retain the RPC-capable frontend and fix forward. A deliberate frontend rollback to Phase 1 requires restoring the previous organizer setup grants first. Database functions or grant changes must be applied transactionally. Existing tournaments and scores require no conversion. The historical `schema.sql` is a starter schema, so rehearse against the effective schema. Never point isolated fixtures at production.

The `docs/backlog-round-progression` branch remains separate. Broader security, performance and public team registration are deferred.

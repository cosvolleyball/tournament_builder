# Tournament Builder database integrity handoff

Development branch `fix/phase-2-database-integrity` starts at `d9204b4`. The Phase 2 frontend is merged to master at `34a1d1ae62a887099d8d734efa5a6b6edbfddda8`. The Pages deployment succeeded, and the public JavaScript bundle contains the new setup and phase RPCs. Both Phase 2 database migrations are installed and verified in production. [PR #16](https://github.com/cosvolleyball/tournament_builder/pull/16) · [Pages deployment](https://github.com/cosvolleyball/tournament_builder/actions/runs/47016196869).

## Changes and evidence

One server transaction creates a tournament or appends a draft division, including teams, pools, assignments, bracket plans and the complete round robin. Ownership comes from the authenticated session. Concurrent divisions serialize on their parent. Publish and Start pool play advance eligible divisions across the tournament. The existing finalization and completion functions remain division-specific.

Organizer pool scores now go through a validated writer that checks ownership under the tournament lock. Public pool submissions and playoff corrections also lock the tournament before the fixture, matching playoff submissions and division finalization. Column grants and draft restrictions preserve organizer settings and whole-tournament deletion while protecting scores, fixture state and lifecycle transitions.

Isolated PostgreSQL tests passed for setup rollback, concurrent divisions, authorization, multi-division progression, the 91-check permission/score matrix and 12 double-elimination scenarios. The 62 Vitest tests, production build, WebKit wizard retry and multi-division activation passed. Both forced playoff submission/correction queue orders passed. The stale submission was rejected after a participant change, and a later correction could not overwrite a played downstream match. Both migrations passed in order on a fresh local copy of the effective schema.

## Release and recovery

Production migration history records `tournament_integrity` as `20261203015853` (repository file `supabase/migrations/20261202215444_tournament_integrity.sql`). All four live setup/lifecycle function bodies matched the rehearsal, the authenticated organizer role can create, and the anonymous role cannot create or advance the tournament.

Production migration history records `validated_score_writes` as `20261203071521`. The four scoring function bodies match the isolated rehearsal. Read-only production checks confirmed that authenticated clients cannot insert, update or delete match or set-score rows directly, or update tournament or division status directly. Public pool and playoff score submissions remain executable. Authenticated organizer scoring, corrections, settings and tournament deletion retain their grants, with ownership and RLS checks in place. All six restrictive policies are installed. [Released migration](https://github.com/cosvolleyball/tournament_builder/blob/34a1d1ae62a887099d8d734efa5a6b6edbfddda8/supabase/migrations/20261202220009_validated_score_writes.sql). Already-open Phase 1 organizer tabs should reload. Both scoring RPC signatures and public read access are preserved.

For recovery, redeploy the RPC-capable frontend at the verified production commit. A deliberate frontend rollback to Phase 1 requires restoring the previous organizer setup grants first. Database functions or grant changes must be applied transactionally. Existing tournaments and scores require no conversion. The historical `schema.sql` is a starter schema, so rehearse against the effective schema. Never point isolated fixtures at production.

The `docs/backlog-round-progression` branch remains separate. Broader security, performance and public team registration are deferred.

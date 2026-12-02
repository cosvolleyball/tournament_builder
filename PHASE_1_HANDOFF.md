# Phase 1 functional reliability

Pool and playoff controls honor each division phase, and Start pool play targets only that division. Files are src/main.tsx, src/repository.ts, src/roundProgression.ts and the targeted Vitest, WebKit and SQL fixtures. Validation passed 62 Vitest tests, the production build, two mobile WebKit scenarios and the existing isolated SQL suite with added pre-phase checks. Read-only production SQL inspection confirmed the existing RPC guards. Future database work can consolidate the separate parent and division lifecycle writes and reconcile the starter schema with the deployed functions.

Validated commit ba61e9f9bdaf29a6014bea10804d67a3246bde55 on fix/phase-1-functional-reliability. PR #14 merged as eeca578066341487cbe7443e11d37c6c98aab1a8. Pages run 46968897635 succeeded. The live entry JavaScript and CSS matched the validated build. No production database changes are required. Keep this handoff on the documentation branch.

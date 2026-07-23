# ADR 0002: Historical Web/sql.js Migration Strategy and Characterization Parity Guard

- Status: Superseded for active frontend transport; retained for internal characterization and cutover/recovery parity
- Date: 2026-07-08

## Historical Context

At the time of this decision, browser and Tauri WebView paths used `sql.js`, so
`src/db/migrate-web.ts` imported the SQL files in `src/db/migrations/` as raw strings and
applied them inside an in-browser database. Because those raw imports are explicit, a new
Node migration could be omitted from the web/sql.js path.

## Current Authority

This ADR no longer describes an active browser or packaged transport. Active browser/source
clients fetch through Vite inline routes or standalone Hono. Packaged Tauri and packaged
hosted access fetch through one verified bundled Hono/better-sqlite3 owner for AppData
`ASF Junban/server/junban.db`. The historical `ASF Junban/junban.db` and the direct
`sql.js` graph are only internal characterization or one-time cutover/recovery surfaces.

## Retained Decision

Keep explicit raw-SQL imports for the internal web/sql.js migrator and guard the list with
tests. `src/db/migrate-web.ts` exports `webMigrationIds` derived from the migration array
used by `runWebMigrations()`. `tests/db/migrate-web.test.ts` compares those IDs, in
application order, with the sorted SQL migration filenames under `src/db/migrations/`.

## Consequences

- Adding a SQL migration requires updating `migrate-web.ts` in the same change.
- The focused parity test detects an omitted or out-of-order migration in the internal
  characterization graph and protects legacy cutover/recovery compatibility.
- This ADR does not introduce migration code generation or make sql.js an active
  frontend persistence path.

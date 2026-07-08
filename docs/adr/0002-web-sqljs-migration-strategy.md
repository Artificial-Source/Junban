# ADR 0002: Web/sql.js Migration Strategy and Parity Guard

- Status: Accepted
- Date: 2026-07-08

## Context

Node runtime paths use Drizzle's SQLite migrator over files in `src/db/migrations/`.
Browser and Tauri WebView paths use `sql.js`, so `src/db/migrate-web.ts` imports the same
SQL files as raw strings and applies them inside the in-browser database.

Because raw SQL imports are explicit, a newly generated migration can be added to the
Node path while being accidentally omitted from the web/sql.js path.

## Decision

Keep explicit raw-SQL imports for the web/sql.js migrator and guard the list with tests.
`src/db/migrate-web.ts` exports `webMigrationIds` derived from the migration array used by
`runWebMigrations()`. `tests/db/migrate-web.test.ts` compares those IDs, in application
order, with the sorted SQL migration filenames under `src/db/migrations/`.

## Consequences

- Adding a SQL migration requires updating `migrate-web.ts` in the same change.
- The focused migration parity test should fail when a migration is omitted or listed out
  of order in the web path.
- This ADR does not introduce migration code generation or remove the current raw-import
  maintenance step.

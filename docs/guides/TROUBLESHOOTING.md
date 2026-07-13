# Troubleshooting

Start by stopping all Junban server, CLI, MCP, Vite/Tauri development, and packaged desktop processes that use the affected storage. Preserve the live database/vault and diagnostics before changing anything. Never test recovery against development or daily-use data; copy it to a disposable directory first.

## SQLite migration or startup failure

Node SQLite startup validates `PRAGMA integrity_check` before migrations. Open, corruption, backup, migration, and post-migration health failures are recorded in `diagnostics.json` beside the configured database by default (or at `JUNBAN_DIAGNOSTICS_PATH`). The thrown error states that existing data was left in place and, when available, includes the exact retained backup and rollback command.

Migration backups are in `<DB directory>/backups/`, use the name `<database>.pre-migration.<UTC timestamp>.db`, and retain the newest three. They are self-contained consistent SQLite images; do not separately merge WAL/SHM files into them.

```bash
# Use the exact DB_PATH from the failed process.
pnpm db:migrate -- --list-backups --db /absolute/path/to/junban.db

# Stop every Junban process, then restore one listed backup.
pnpm db:migrate -- --restore /absolute/path/to/backups/junban.db.pre-migration.<timestamp>.db --db /absolute/path/to/junban.db

# Re-run pending migrations only after verifying the restored database/path.
pnpm db:migrate -- --db /absolute/path/to/junban.db
```

Restore validates the selected backup, atomically replaces the database, removes stale `-wal`/`-shm` sidecars, and validates the result. If backup validation fails, preserve it and choose another snapshot; do not edit `__drizzle_migrations` or tables manually. If no backup exists, preserve `junban.db`, `junban.db-wal`, `junban.db-shm`, and `diagnostics.json` together and seek SQLite recovery assistance before any reset.

A backup-creation error means repository migrations were not started. Fix the reported path, ownership, free-space, or I/O problem and retry; do not bypass the backup.

## Packaged Tauri/sql.js recovery

Packaged desktop data lives below the OS-managed AppData root for `com.asf.junban`, under `ASF Junban/`:

- `junban.db` — final image
- `junban.db.tmp` — fully written candidate awaiting promotion
- `junban.db.bak` — ordinary atomic-save rollback candidate
- `backups/junban.db.pre-migration.db` — one retained pre-migration image
- `junban.db.corrupt` — quarantined invalid final image

On startup Junban validates candidates in this order: final, temp, ordinary backup, retained migration backup. It refuses to create an empty replacement if persisted candidates exist but none validate. Before pending migrations it atomically retains the pre-migration image; after migration it immediately persists through temp/backup promotion. Backup, migration, or promotion failure aborts startup.

For manual recovery, close Junban and copy the entire `ASF Junban` directory elsewhere first. Prefer restarting once so built-in validation/recovery can select a valid candidate. If no candidate validates, preserve all files for analysis rather than deleting them. The Settings > About error log includes browser/Tauri storage and migration diagnostics when the UI can start.

## Markdown transaction recovery

Private Markdown recovery state is under `$XDG_STATE_HOME/junban/markdown-recovery/` (default `~/.local/state/junban/markdown-recovery/`) or `%LOCALAPPDATA%/junban/markdown-recovery/`. Current transactions contain a `marker.json` and `entries/` touched-path journal; each ready record is hash-bound to an optional original-byte payload. Do not rename, edit, or fabricate markers/entries. Junban accepts only provenance-bound, owner/mode-validated state, replays ready entries in reverse, removes the stale lock last, and otherwise fails closed. Preserve the entire hashed vault-state directory if automatic recovery reports a malformed/corrupt entry.

For `JUNBAN_MARKDOWN_PRIVATE=false`, an interrupted shared-vault notice/lock is intentionally a manual stop signal. Stop all writers, copy the live vault and the originating account's identified journal aside, inspect only the vault-relative paths named by ready records, then restore or merge with ACL-aware tools. Unrelated attachments and `.git` content are not journaled. Remove the shared notice, fixed lock, and transaction state only after verifying the live vault; never point one account at another account's private state or fabricate a recovery marker. See [Storage transaction recovery](../backend/STORAGE.md#transaction-recovery-and-rollback-guidance) for the full private/shared guarantees.

## Port already in use

```bash
lsof -i :5173 | grep LISTEN
kill <PID>
```

Change the configured port only after identifying the process; avoid killing unrelated services.

## Installation or TypeScript failures

```bash
pnpm store prune
rm -rf node_modules
pnpm install --frozen-lockfile
pnpm typecheck
```

If schema files changed, inspect and back up the selected database before running `pnpm db:migrate`.

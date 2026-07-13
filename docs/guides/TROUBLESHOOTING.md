# Troubleshooting

Start by stopping all Junban server, CLI, MCP, Vite/Tauri development, and packaged desktop processes that use the affected storage. Preserve the live database/vault and diagnostics before changing anything. Never test recovery against development or daily-use data; copy it to a disposable directory first.

## SQLite migration or startup failure

Node SQLite startup validates `PRAGMA integrity_check` before migrations. Open, corruption, backup, migration, and post-migration health failures are recorded in `diagnostics.json` beside the configured database by default (or at `JUNBAN_DIAGNOSTICS_PATH`). The thrown error states that existing data was left in place and, when available, includes the exact retained backup and rollback command.

Migration backups are in `<DB directory>/backups/`, use the name `<database>.pre-migration.<UTC timestamp>.db`, and retain the newest three. They are self-contained consistent SQLite images; do not separately merge WAL/SHM files into them.

```bash
# Use the exact DB_PATH from the failed process. These commands do not open it as the live app DB.
pnpm cli -- recovery list --db /absolute/path/to/junban.db

# Stop every Junban process, then explicitly select one listed snapshot.
pnpm cli -- recovery restore /absolute/path/to/backups/junban.db.pre-migration.<timestamp>.db --db /absolute/path/to/junban.db

# Installed CLI equivalents:
junban recovery list --db /absolute/path/to/junban.db
junban recovery restore /absolute/path/to/backups/junban.db.pre-migration.<timestamp>.db --db /absolute/path/to/junban.db

# Re-run pending migrations only after verifying the restored database/path.
pnpm db:migrate -- --db /absolute/path/to/junban.db
```

Explicit restore first creates a private `<database>.restore.lock.json` ownership record containing the resolved path, owner identity, nonce, PID, process-start identity/timestamp, lock-start timestamp, and operation purpose. It does this before examining any old marker. Restore then validates and stages the selected image, writes a durable `<database>.restore-in-progress.json` marker, quarantines the main database plus any `-wal`/`-shm` sidecars as one recoverable set, publishes and validates the staged main image with no live sidecars, syncs file and directory state, and only then removes quarantine/marker state and its lock.

Node startup, `getDb()`, and migrations use the same lock boundary. When another restore owner is live, they wait briefly, record owner diagnostics, and fail closed without reading the marker or opening SQLite. Retry after that process finishes. If the owner was killed, startup proves the PID dead, reclaims the stale lock, then completes or rolls back the marker: early phases restore the complete original set, while a fully quarantined/published valid image is completed. Process-start identity is compared where the OS makes it available so a reused PID is not mistaken for the old owner; an indeterminate live PID is treated as live.

Never manually delete or edit the lock, marker, or artifacts. An unreadable, malformed, wrong-path, replaced, or otherwise corrupt ownership lock is intentionally preserved and blocks startup. Stop every Junban process, copy the complete database directory, and seek recovery assistance. Likewise, if backup validation fails, preserve it and choose another snapshot; do not edit `__drizzle_migrations` or tables manually. If no backup exists, preserve `junban.db`, `junban.db-wal`, `junban.db-shm`, `junban.db.restore.lock.json`, `junban.db.restore-in-progress.json`, restore artifacts, and `diagnostics.json` together before any reset. Stale WAL replay is blocked rather than guessed through.

A backup-creation error means repository migrations were not started. Fix the reported path, ownership, free-space, or I/O problem and retry; do not bypass the backup.

## Packaged Tauri/sql.js recovery

Packaged desktop data lives below the OS-managed AppData root for `com.asf.junban`, under `ASF Junban/`:

- `junban.db` — final image
- `junban.db.tmp` — fully written candidate awaiting promotion
- `junban.db.bak` — ordinary atomic-save rollback candidate
- `junban.db.save-in-progress.json` — generation marker tying `.tmp`/`.bak` to the interrupted current save
- `backups/junban.db.pre-migration.db` — one retained pre-migration image for explicit rollback only
- `junban.db.corrupt` — quarantined invalid final image

Startup accepts a valid final image first. Automatic generic-corruption recovery may promote `.tmp` only when its size/SHA-256 matches the active save marker, or `.bak` only when that same marker proves it was created from the interrupted current save. Unmarked, mismatched, or stale ordinary artifacts are preserved and are not eligible. A retained pre-migration snapshot is never an automatic candidate: silently choosing it could roll back successful migrations and newer user data. If no eligible current-generation candidate remains, startup preserves every file and fails closed with explicit restore guidance instead of creating an empty database or silently applying an old snapshot.

Packaged publication crosses a main-window-only native boundary; the renderer cannot supply filesystem paths or request a general fsync. Rust maps fixed operation enums to the Junban-owned AppData files, rejects traversal and symlink/reparse-point components, writes new staged files with `File::sync_all`, and syncs the containing namespace after each rename or removal before returning. On Windows, where Win32 exposes no supported POSIX-style directory-fsync primitive, `File::sync_all` flushes staged file handles and fixed renames use `MoveFileExW(MOVEFILE_WRITE_THROUGH)` as the namespace durability boundary. A failed or malformed native outcome is not acknowledged as durable. Browser/source fallback keeps the same temp/marker ordering but is explicitly best effort across process or power loss.

Power-loss recovery is characterized at each publication boundary:

| Last completed phase                                       | Possible files                   | Startup result                                       |
| ---------------------------------------------------------- | -------------------------------- | ---------------------------------------------------- |
| Staged image content synced; marker not published          | old `junban.db`, unmarked `.tmp` | use the old final; the unmarked temp is not selected |
| Marker published and directory synced; old final not moved | old final, marked `.tmp`, marker | roll back temp/marker and use the old final          |
| Old final moved to `.bak` and directory synced             | marked `.tmp`, `.bak`, marker    | promote the hash-matched current temp, then clean up |
| Current temp promoted and directory synced                 | current final, `.bak`, marker    | use the current final and finish cleanup             |
| Backup and marker removals synced                          | current final only               | use the current final normally                       |

Before pending migrations Junban durably retains the pre-migration image; after migration it immediately persists through the same synced marked temp/backup promotion. Backup, migration, native sync, or promotion failure aborts startup. An explicit browser/sql.js migration restore validates the retained image, publishes it through the same marked save path, and records a warning diagnostic that an older snapshot was intentionally selected.

For manual recovery, close Junban and copy the entire `ASF Junban` directory elsewhere first. Restart once only to let a marked current-generation save finish or roll back. If the error says only the migration snapshot remains, inspect the copied snapshot and explicitly restore it with the Node recovery CLI by passing absolute paths to `backups/junban.db.pre-migration.db` and the AppData `junban.db`, for example `junban recovery restore <AppData>/ASF\ Junban/backups/junban.db.pre-migration.db --db <AppData>/ASF\ Junban/junban.db`. This is an intentional old-data rollback; reopen Junban to reapply pending migrations. If no candidate validates, preserve all files for analysis rather than deleting them. The Settings > About error log includes browser/Tauri storage and migration diagnostics when the UI can start.

## Markdown transaction recovery

Private Markdown recovery state is under `$XDG_STATE_HOME/junban/markdown-recovery/` (default `~/.local/state/junban/markdown-recovery/`) or `%LOCALAPPDATA%/junban/markdown-recovery/`. Current transactions contain a `marker.json` and `entries/` touched-path journal; each ready record is hash-bound to an optional original-byte payload. Do not rename, edit, or fabricate markers/entries. Junban accepts only provenance-bound, owner/mode-validated state, recreates recorded parent directories before reverse replay, fsyncs restored files and every changed namespace parent, removes the stale lock last, and otherwise fails closed. Preserve the entire hashed vault-state directory if automatic recovery reports a malformed/corrupt entry.

An `ownership mismatch` during full-ID path migration is not a recovery marker problem. Stop writers, copy the vault, inspect the IDs in both task frontmatters or `_project.yaml` files, and preserve both records before resolving the canonical destination. Do not delete the occupied path merely because its readable slug matches. Legacy slug/suffix paths that exactly match the old derivation migrate on a successful write; unknown attachments left in an old project directory are intentional and must be reviewed manually.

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

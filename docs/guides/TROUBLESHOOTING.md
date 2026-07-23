# Troubleshooting

Start by stopping all Junban server, CLI, MCP, Vite/Tauri development, and packaged desktop processes that use the affected storage. Preserve the live database/vault and diagnostics before changing anything. Never test recovery against development or daily-use data; copy it to a disposable directory first.

## UI load or save failure

Do not interpret an inline load error as deletion. Projects, sections, labels, plugins, plugin views, saved filters, comments, activity, and About system counts distinguish failed loading from a confirmed empty/missing/zero result and retain scoped last-known data where available. Use the local **Retry** action first. A failed optimistic setting remains visibly unsaved and does not authorize reminder delivery; its retry writes the retained exact value. A failed onboarding-marker read shows **Retry setup status** instead of silently skipping setup. Plugin messages saying **applied; refresh pending** mean the mutation already happened: use **Retry refresh** and do not repeat or reverse the plugin action.

A definite saved-filter pre-commit failure is different from an applied-persistence-pending warning. The acknowledged Sidebar list remains unchanged, while Filters & Labels retains the exact add/update/delete intent, update-field patch and compare-and-set base, and editable draft even if you left the view before the failure arrived. Return to Filters & Labels and use **Retry saving filters** / **Retry deleting filter** to re-evaluate the same action safely, **Edit retained draft** to review the intended add/update fields merged over the latest filter, or **Cancel change** to discard it. A disjoint newer field is preserved; a conflict notice means a newer change touched one of the same intended fields, so Junban does not write until you review/edit or cancel it. During an exact retry, Retry/Edit/Cancel remain disabled and busy even after leaving and returning, and Cancel cannot discard a change that may still apply. Junban will not overwrite unrelated newer values or resurrect a removed filter. Recovery errors are URL-sanitized and bounded before display.

A saved-filter warning saying the change was applied but saving is pending means Sidebar and Filters & Labels are already showing the exact applied list. In packaged desktop mode use the global **Retry save** action; after its acknowledgement, the management warning clears automatically. In browser/server mode, if no exact retry is offered, follow the storage guidance and do not add, edit, or delete the same filter again to try to force persistence. The warning and exact list survive leaving and returning to Filters & Labels. Onboarding remains open until every setting write, plugin approval, and completion marker is acknowledged.

Open **Settings > About > Error Logs** after reproducing the problem and copy the support output before clearing browser/app data or restarting services. UI recovery diagnostics identify the resource/stage and sanitized failure category; URL credentials, query values, and fragments are removed. They intentionally do not prove that a project/plugin/comment was deleted. For an updater message saying the update is installed and awaiting restart, use **Restart now**: do not rerun the installer or start another update check.

## Onboarding server connection recovery

If the first-run onboarding finish step fails because the server connection is not configured (for example, a browser/source run that has not yet entered the server URL and token), the wizard offers **Open Server Connection settings**. Activating it suspends onboarding without persisting the completion marker, so setup is not falsely marked done. The app performs an ordered handoff: it waits for the onboarding dialog's focus-isolation cleanup before opening Settings on the Data tab, so the two modal focus scopes never overlap. Enter the server URL and token under Settings > Data > Server Connection, save, and close Settings. The still-uncompleted wizard is then restored on the following frame so you can retry the finish step. The token is entered only in Settings > Data and is never embedded in client assets or exposed in diagnostics. If the connection still fails after saving, use the wizard's **Retry setup** alert.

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

Every file-backed Node `getDb()` creates a private `<database>.live-connections/<nonce>.lease.json` record while holding the startup/restore ownership lock and before `better-sqlite3` opens the pathname. It retains that lease even while the cached connection is idle. The record contains the resolved path, process owner/lease nonce, PID, and process-start identity/timestamps. Same-process clients share one record by reference count. Path switches, reset/close, server disposal, one-shot CLI completion, and normal process exit close SQLite first, remove the last reference, and sync the lease directory. A crash leaves the record for proven-stale recovery. On Windows the same exclusive-create/closed-handle protocol is used; mode bits defer to inherited NTFS ACLs and directory sync is used where supported.

Explicit restore first creates `<database>.restore.lock.json`, then—while no startup can create a new lease—inspects every live-connection record. Any live owner refuses restore before the old marker or database set is changed. Retry only after that process shuts down. A dead PID or mismatched process-start identity proves a crash/PID reuse and permits stale lease reclamation. Restore then validates and stages the selected image, writes `<database>.restore-in-progress.json`, quarantines the main database plus any `-wal`/`-shm` sidecars as one recoverable set, publishes and validates the staged main image with no live sidecars, syncs file and directory state, and only then removes quarantine/marker state and its ownership lock.

Node startup, `getDb()`, and migrations use the same ownership-lock boundary. When another restore owner is live, they wait briefly, record diagnostics, and fail closed without reading the marker or opening SQLite. Migrations re-enter that lock while the connection's lease stays held; restore refuses leases rather than waiting for them, so there is no reverse lock order. If a restore owner was killed, startup proves the PID dead, reclaims the stale ownership lock, then completes or rolls back the marker. Marked recovery likewise refuses if any live connection lease exists. Process-start identity is compared where the OS makes it available so a reused PID is not mistaken for the old owner; an indeterminate live PID is treated as live.

Use `recovery list --json` to inspect `restoreLock` and `connectionLeases` without opening the target database. A lease reported `live` means that process must be shut down; a lease reported `stale` is reclaimed by the next connection startup, explicit restore, or marked recovery. Never manually delete or edit a lock, lease, marker, or artifact. An unreadable, malformed, wrong-path, replaced, or otherwise corrupt coordination record is intentionally preserved and blocks restore/recovery. Stop every Junban process, copy the complete database directory, and seek recovery assistance. Likewise, if backup validation fails, preserve it and choose another snapshot; do not edit `__drizzle_migrations` or tables manually. If no backup exists, preserve `junban.db`, `junban.db-wal`, `junban.db-shm`, `junban.db.restore.lock.json`, `junban.db.live-connections/`, `junban.db.restore-in-progress.json`, restore artifacts, and `diagnostics.json` together before any reset. Stale WAL replay is blocked rather than guessed through.

A backup-creation error means repository migrations were not started. Fix the reported path, ownership, free-space, or I/O problem and retry; do not bypass the backup.

## Packaged desktop storage and recovery

Packaged desktop data lives below the OS-managed AppData root for `com.asf.junban`. The active database is `ASF Junban/server/junban.db`. One bundled Node/Hono server process owns that database and WAL generation; the Tauri renderer uses its token-protected loopback API and never opens sql.js or the active SQLite path. The served-web host created by `pnpm share:host` deliberately uses this same database. Close the packaged app before `pnpm share:host:start`; an `owner.lock` prevents both processes from owning it at once.

The first authority startup recovers the historical sql.js namespace before opening the live better-sqlite3 database. It accepts a valid legacy final first, or a `.tmp`/`.bak` only when the exact save-in-progress marker proves that artifact belongs to the interrupted current generation. It validates SQLite integrity, retains and verifies `ASF Junban/backups/desktop-authority-v1/junban.db.pre-cutover.db`, and publishes the copy under `server/`. A synced transition marker makes guard/authority publication replayable. On Windows, an already-published backup or server database is reused only when it hashes to the expected candidate; a mismatch is preserved and blocks startup. The exact downgrade guard is installed before `server/storage-authority.json` commits. A retained backup is never selected automatically.

After authority commits, Junban leaves an exact fail-closed pair at `ASF Junban/junban.db.tmp` and `junban.db.save-in-progress.json`. This is an intentional downgrade guard whose marker cannot validate the non-SQLite temp bytes. Startup accepts an intact pair without rewriting it and can recreate both only when the entire legacy write namespace is clean/missing. Any final/temp/backup/marker/WAL/SHM mixture, malformed or tampered guard, or attempted old-version write produces `LEGACY_DOWNGRADE_ARTIFACTS_PRESENT` and preserves every artifact for diagnosis; expected `junban.db.corrupt` evidence and retained backups are never guard-cleaned. Older packaged versions must not recreate or own `ASF Junban/junban.db`; do not delete or edit the guard, authority marker, owner lock, token/config files, WAL/SHM files, or retained backup. An invalid active database, build mismatch, occupied port, or unverifiable bundled server artifact likewise blocks startup without importing an application graph or creating empty replacement data.

The main-window startup recovery screen shows only bounded error codes and actions. **Retry** retries the same configuration. **Save port and repair runtime config** explicitly replaces only invalid/missing runtime credentials (or changes the loopback port); a healthy installed token is never rotated implicitly. **Restore verified pre-cutover backup** is enabled only after accepting loss of all post-cutover changes and succeeds only when the fixed backup and authority marker validate. Native recovery stops the server, archives the current database plus any WAL/SHM generation under `backups/desktop-authority-v1/explicit-recovery/`, removes the old WAL/SHM, atomically publishes the validated backup, retains authority, and restarts the app. There is no automatic rollback path after authority commit. Packaged Quick Capture performs only the same read-only runtime admission before importing its event-only graph. If that fails, it shows a focused `role=alert` instruction to open the main Junban window; Quick Capture has no retry, repair, restore, or restart command and never falls back to direct storage.

Before manual inspection, stop the packaged app, `share:host:start`, CLI, MCP, and every other Junban process, then copy the complete `ASF Junban` directory elsewhere. Prefer the bounded recovery-screen action. If it cannot run, preserve the directory and diagnostics for analysis instead of deleting files or opening a backup as the live database. The internal sql.js direct-service harness remains separate and does not authorize changes to the packaged server namespace.

## Markdown vault capacity error

`MARKDOWN_VAULT_CAPACITY_EXCEEDED` means the vault is above the supported 15,000 user-recognized-Junban-file ceiling or the requested write/import would cross it. The count includes task Markdown, project metadata, chat sessions, task comment/activity metadata, plugin files, reminder state, and other user/domain aggregates. The bounded `_operation_receipts.json` authority is reserved system metadata and does not consume a user slot; it still consumes disk, participates in private atomic replacement/journal/recovery, and is independently capped at 512 rows, 64 MiB of logical receipt results/reservations, and 130 MiB of physical nested-JSON storage. Startup checks that physical size from stable file metadata before reading the aggregate, so an oversized corrupt/shared-vault file fails closed without a full-file allocation. Attachments, `.git`, and recovery files do not count. SQLite is uncapped.

The error is non-destructive. The rejected transaction publishes no task events or partial record writes. Reads, writes to existing recognized files, one-for-one file renames/moves, no-op deletions, and true deletions remain available at or above the ceiling; durable dispatch can create/update its reserved receipt authority before such a cleanup deletion even when that file was absent. Delete records to reduce usage when practical. Any operation that needs another user-recognized path remains blocked, and no-op deletions do not create empty user aggregates. Never delete or edit `_operation_receipts.json` to make room: doing so can destroy fail-closed replay authority without increasing reported user capacity. The dedicated migration reader is uncapped. Do not use Settings JSON export/import as a vault conversion: generic import is capped at 10,000 tasks and does not represent every storage category.

Verified full-record migration:

1. Stop every Junban process and copy the complete Markdown vault to a separate backup location.
2. Preview without creating a destination: `junban storage migrate --source /absolute/vault --destination /absolute/new-junban.db --dry-run` (source checkout: `pnpm cli -- storage migrate ...`).
3. Run the same command without `--dry-run`. The destination and its WAL/SHM/rollback-journal sidecars must be absent; the source may exceed 15,000 recognized files. If migration reports unresolved Markdown recovery/lock state, close writers and open the vault normally to complete authenticated recovery before retrying; migration itself never replays or cleans source state.
4. Confirm the reported inventories, matching SHA-256 checksums, SQLite integrity, zero foreign-key violations, stable source result, and confirmed (or explicitly unsupported) directory sync. Then configure `STORAGE_MODE=sqlite` and `DB_PATH` to the published destination.
5. Retain the source backup for attachments, `.git`, arbitrary unrecognized vault files, and physical Markdown layout, none of which are SQLite domain records.

Messages without Markdown numeric IDs receive deterministic SQLite IDs that retain exact per-session source order and Markdown latest-session/tie behavior; impossible mixed-ID order/collision layouts abort. Plugin permission rows receive a migration timestamp because Markdown stores no permission timestamp. Empty chat files are counted but have no standalone SQLite row because sessions are derived from messages. Non-finite human-edited numeric fields and non-JSON canonical values fail before destination creation. Any other pre-publication mismatch removes the temp database.

`PUBLISHED_DURABILITY_UNCONFIRMED` is different: the complete validated destination was already atomically linked, but a real destination-directory fsync failed. Do not delete or rerun over the destination. Leave its private retained marker/temp hard-link state intact, correct disk/permission/I/O conditions, inspect with `junban storage status`, then run `junban storage migrate --destination /same/path.db --verify`. Verification rechecks the retained inode and retries directory fsync before clearing state; only then does the command report confirmed migration. An explicitly unsupported directory-sync operation is reported as unsupported rather than treated as an I/O failure.

The 15,000 user-file ceiling is conservative relative to measurement: 20,000 task files took about 783 ms for a locked mutation, while 50,000 took about 1.95 seconds and exceeded the 1,000 ms budget. Project/chat/metadata files consume the same user ceiling so they cannot silently consume that headroom; reserving one bounded system-authority path does not permit unbounded user growth.

A true deletion of a very large hierarchy can take minutes because private recovery must journal every removed file before unlinking it. Do not kill the process merely because a 15,000-file cleanup is not interactive. The 15k wide/deep benchmark completed exact delete/undo without recursion or stack overflow, with a 600-second executable budget for each destructive phase. If an operation actually fails or the process stops, preserve the vault and authenticated recovery state and follow the recovery procedure below rather than manually removing journals.

## Markdown transaction recovery

Private Markdown recovery state is under `$XDG_STATE_HOME/junban/markdown-recovery/` (default `~/.local/state/junban/markdown-recovery/`) or `%LOCALAPPDATA%/junban/markdown-recovery/`. Its hash now identifies the canonical physical vault: an existing selection is native-realpathed, a missing vault is anchored to its real existing parent, and insensitive filesystems use a folded identity. Direct, symlink, and case-only aliases therefore consult one directory and one lock; case-distinct Linux paths remain separate. Current transactions contain a `marker.json` and `entries/` touched-path journal; each ready record is hash-bound to an optional original-byte payload. Do not rename, edit, or fabricate markers/entries. Junban accepts only provenance-bound, owner/mode-validated state, recreates recorded parent directories before reverse replay, fsyncs restored files and every changed namespace parent, removes the stale lock last, and otherwise fails closed. Preserve the entire hashed vault-state directory if automatic recovery reports a malformed/corrupt entry.

A `physical ancestor changed`, `ownership/path identity changed`, `appeared during locked creation`, or `ambiguous case-fold-equivalent` error means the selected pathname changed between canonical selection and its lock/mutation boundary. Stop every writer and filesystem synchronization tool. Do not retry against a different alias and do not delete either lock/recovery state. Copy the real parent, the selected vault, sibling shared lock/notices, and the reported hashed recovery directory together; then inspect whether a mount, symlink, rename, case-only duplicate, or replacement directory changed. Retry only after one unambiguous physical vault remains at the selected canonical path with the intended owner/permissions. An empty root left by a crash during first creation is safe to preserve: private startup validates it and completes authenticated recovery; shared mode deliberately retains its stop signal for manual reconciliation.

An `ownership mismatch` or `case-fold-equivalent` error during full-ID path migration is not a recovery marker problem. Stop writers, copy the vault, and inspect the persisted owner in task frontmatter, `_project.yaml`, `_chat` (`sessionId` or legacy message rows), or `_task_meta` (`taskId` or legacy comment/activity rows). Preserve every record before resolving the canonical destination; never delete or rename an occupant merely because its readable slug or filename casing looks equivalent. Exact legacy task/project/chat/task-metadata derivations migrate on a successful locked write. The touched-path journal rolls migration back with its surrounding operation and authenticated private recovery restores pre-migration names after a crash. Unknown attachments left in an old project directory are intentional and must be reviewed manually.

For `JUNBAN_MARKDOWN_PRIVATE=false`, an interrupted shared-vault notice/lock is intentionally a manual stop signal. Stop all writers, copy the live vault and the originating account's identified journal aside, inspect only the vault-relative paths named by ready records, then restore or merge with ACL-aware tools. Unrelated attachments and `.git` content are not journaled. Remove the shared notice, fixed lock, and transaction state only after verifying the live vault; never point one account at another account's private state or fabricate a recovery marker. See [Storage transaction recovery](../backend/STORAGE.md#transaction-recovery-and-rollback-guidance) for the full private/shared guarantees.

## Reminder notification not shown

First open **Settings > Advanced > Notifications** and read the runtime-specific permission status.

- `notif_browser` controls the system channel. In Tauri this is the bounded native Rust path; in web builds it is the browser Notification API. `notif_toast` independently controls the accessible in-app reminder alert. Existing global/reminder sound toggles and volume control sound.
- Permission denial or API unavailability is not treated as successful system delivery. Enabled toast/sound channels are used instead. If every channel is disabled, Junban intentionally consumes the occurrence as `suppressed` rather than retrying forever.
- Closing a desktop window to the tray leaves the process and Rust 30-second heartbeat running. Sleep is caught up on the next tick. **Quit Junban** stops all channels until the next launch. Browser pages must remain open and may be throttled in the background; visibility and online resume trigger catch-up.
- On Windows, install Junban before relying on native banners. Development/portable runs may lack app identity. On every desktop OS, an accepted plugin request cannot reveal whether Focus, Do Not Disturb, notification-center settings, or another OS policy suppressed the banner.
- Native desktop delivery is immediate only. There are no native scheduled reminders, action buttons, or notification-click routing to troubleshoot. Use the in-app toast **View** action to open a task.

If a channel throws, Junban records a privacy-safe `reminders` diagnostic and releases the occurrence through bounded backend retry. Settings > About > Error Logs should show status/runtime categories but never task titles or reminder IDs. Do not delete or edit reminder audit rows to force a retry; bring Junban online/running and let lease/claim expiry reconcile it. See [Reminder Notification Delivery](NOTIFICATIONS.md) for the matrix.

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

## Complete backup recovery

Use Settings > Data > Complete backup for exact supported-record recovery; generic Task transfer is intentionally lossy. Restore requires a fresh/restore-ready target and an explicit confirmation. If a download or restore response is lost, keep the displayed operation pending/unknown and use the exact retry offered by the app; do not create a new backup identity or dismiss an unresolved outcome. A committed restore may require a server restart or browser reload; direct sql.js flushes before reload. Wrong identity/checksum reuse is rejected rather than applied approximately.

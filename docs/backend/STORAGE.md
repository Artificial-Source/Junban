# Storage Abstraction

The `src/storage/` directory implements Junban's dual-backend storage architecture. Both SQLite and Markdown backends implement the same `IStorage` interface, allowing the app to swap backends without changing any business logic.

## Files

| File                  | Purpose                                                                    |
| --------------------- | -------------------------------------------------------------------------- |
| `interface.ts`        | `IStorage` interface + row types (`TaskRow`, `ProjectRow`, `TagRow`, etc.) |
| `sqlite-backend.ts`   | SQLite implementation wrapping Drizzle ORM queries                         |
| `mutation-tracked.ts` | Direct-runtime decorator that marks successful storage mutations dirty     |
| `markdown-backend.ts` | Markdown files with YAML frontmatter, in-memory indexes                    |
| `markdown-utils.ts`   | YAML parsing/formatting helpers for the Markdown backend                   |

## IStorage Interface

Defined in `interface.ts`. All methods are synchronous (both backends return values directly, no promises).

### Row Types

| Type                           | Key Fields                                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TaskRow`                      | id, title, status (`"pending"` / `"completed"` / `"cancelled"`), priority, dueDate, recurrenceSourceId, parentId, sectionId, estimatedMinutes, actualMinutes |
| `ProjectRow`                   | id, name, color, icon, parentId, isFavorite, viewStyle (`"list"` / `"board"` / `"calendar"`), sortOrder, archived                                            |
| `TagRow`                       | id, name, color                                                                                                                                              |
| `SectionRow`                   | id, projectId, name, sortOrder, isCollapsed                                                                                                                  |
| `TaskCommentRow`               | id, taskId, content                                                                                                                                          |
| `TaskActivityRow`              | id, taskId, action, field, oldValue, newValue                                                                                                                |
| `TaskRelationRow`              | taskId, relatedTaskId, type (`"blocks"`)                                                                                                                     |
| `DailyStatRow`                 | id, date, tasksCompleted, tasksCreated, minutesTracked, streak                                                                                               |
| `TemplateRow`                  | id, name, title, description, priority, tags, projectId, recurrence                                                                                          |
| `ChatMessageRow`               | sessionId, role, content, toolCallId, toolCalls                                                                                                              |
| `PluginSettingsRow`            | pluginId, settings (JSON string)                                                                                                                             |
| `AppSettingRow`                | key, value                                                                                                                                                   |
| `ReminderOccurrenceRow`        | deterministic task/time identity, status, claim, attempts/retry, delivery audit, bounded error, timestamps                                                   |
| `ReminderDeliveryLeaseRow`     | fixed `global` scope, ownerId, expiry, timestamps                                                                                                            |
| `OperationReceiptRow`          | operation/identity key, issuance/fingerprint authority, state, exact replay JSON, byte reservation, timestamps                                               |
| `OperationReceiptAuthorityRow` | fixed task-mutation scope, pruning cutoff, timestamp                                                                                                         |
| `MutationResult`               | changes (affected row count)                                                                                                                                 |

### Method Groups

| Group                | Methods                                                                                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tasks                | `listTasks`, `listTasksFiltered`, `listTasksByParent`, `getTask`, `getTaskByRecurrenceSourceId`, `insertTask`, `insertTaskWithId`, `updateTask`, `deleteTask`, `deleteManyTasks`, `updateManyTasks`, `listTasksDueForReminder`                        |
| Task-Tag Relations   | `getTaskTags`, `getTaskTagsByTaskIds`, `listAllTaskTags`, `insertTaskTag`, `deleteTaskTags`, `deleteManyTaskTags`                                                                                                                                     |
| Projects             | `listProjects`, `getProject`, `getProjectByName`, `insertProject`, `updateProject`, `deleteProject`                                                                                                                                                   |
| Tags                 | `listTags`, `getTag`, `getTagByName`, `insertTag`, `deleteTag`                                                                                                                                                                                        |
| Sections             | `listSections`, `getSection`, `insertSection`, `updateSection`, `deleteSection`                                                                                                                                                                       |
| Task Comments        | `listTaskComments`, `getTaskComment`, `insertTaskComment`, `updateTaskComment`, `deleteTaskComment`                                                                                                                                                   |
| Task Activity        | `listTaskActivity`, `getTaskActivity`, `insertTaskActivity`, `deleteTaskActivity`                                                                                                                                                                     |
| Task Relations       | `listTaskRelations`, `getTaskRelations`, `insertTaskRelation`, `deleteTaskRelation`, `deleteAllTaskRelations`                                                                                                                                         |
| Reminder Occurrences | `reconcileReminderOccurrences`, `getReminderOccurrence`, `insertReminderOccurrence`, `deleteReminderOccurrence`, claim/complete/fail and diagnostics operations                                                                                       |
| Daily Stats          | `getDailyStat`, `upsertDailyStat`, `listDailyStats`                                                                                                                                                                                                   |
| Templates            | `listTemplates`, `getTemplate`, `insertTemplate`, `updateTemplate`, `deleteTemplate`                                                                                                                                                                  |
| Chat                 | `listChatMessages`, `insertChatMessage`, `deleteChatSession`, `getLatestSessionId`, `listChatSessions`, `renameChatSession`                                                                                                                           |
| Plugin Settings      | `loadPluginSettings`, `savePluginSettings`                                                                                                                                                                                                            |
| Plugin Permissions   | `getPluginPermissions`, `setPluginPermissions`, `deletePluginPermissions`                                                                                                                                                                             |
| App Settings         | `getAppSetting`, `setAppSetting`, `deleteAppSetting`                                                                                                                                                                                                  |
| AI Memories          | `listAiMemories`, `insertAiMemory`, `updateAiMemory`, `deleteAiMemory`; mutations return `MutationResult` so no-op writes remain clean                                                                                                                |
| Reminder Delivery    | `acquireReminderDeliveryLease`, `renewReminderDeliveryLease`, `releaseReminderDeliveryLease`, `reconcileReminderOccurrences`, `claimDueReminderOccurrences`, `completeReminderOccurrence`, `failReminderOccurrence`, `getReminderDeliveryDiagnostics` |
| Operation Receipts   | `listOperationReceipts`, `getOperationReceipt`, `insertOperationReceipt`, `updateOperationReceipt`, `deleteOperationReceipt(s)`, `getOperationReceiptAuthority`, `setOperationReceiptAuthority`                                                       |
| Transactions         | `runInTransaction`                                                                                                                                                                                                                                    |

## Shared backend contract

`tests/storage/storage-contract.ts` defines one reusable behavioral suite, invoked for both an in-memory migrated SQLite backend and a disposable Markdown vault by `tests/storage/storage-contract.test.ts`. It covers tasks/projects/tags/sections, templates, app and plugin settings/permissions, chat messages and session metadata, AI memories, transaction commit/rollback, recurrence-source uniqueness, affected-row counts, duplicate keys, missing references, and no-op/error atomicity. Backend-specific filesystem, SQL, privacy, and recovery tests remain separate. New `IStorage` implementations must pass this suite rather than copying backend-specific expectations.

The contract makes returned `TaskRow.description` a hydrated value for every task read surface, requires duplicate task-tag and AI-memory inserts to fail without replacing state, and defines chat-session deletion `changes` as the number of removed messages. These invariants match SQLite and are now enforced by Markdown as well.

## Durable reminder invariants

- Occurrence identity is `encodeURIComponent(taskId) + "@" + normalized UTC ISO milliseconds`; task/time uniqueness is enforced independently as well.
- Reconciliation materializes pending task reminders and cancels non-delivered rows when the task is missing, completed/cancelled, or has a different/cleared reminder. If that exact task/time intent becomes pending again (edit A→B→A, uncomplete, or delete/restore), its cancelled row is atomically reactivated with attempts, claim, retry time, delivery fields, and error reset. A delivered row is never reactivated; while it matches current task intent it remains protected terminal state and prevents duplicate delivery.
- Only the unexpired global lease owner may claim. Claims are bounded and ordered by retry/schedule/ID. A retry by that owner first returns its still-active claimed rows without extending expiry or incrementing attempts, then fills any remaining batch capacity with new claims. This recovers a committed batch after a lost response while other owners remain excluded. Expired claims return to pending for crash recovery.
- Failure releases the claim, stores a control-character-free 1,000-character error, and schedules exponential retry capped at one hour. Completion is idempotent and clears `task.remindAt` only when its normalized current value still equals the occurrence schedule; an edit racing completion therefore survives.
- Reminder edits and snoozes materialize a new task/time occurrence and retain the prior cancelled audit. Recurrence generation materializes the shifted task reminder in the same task transaction.
- Terminal delivered/cancelled audits that are not needed for current task intent are retained newest-first for at most 90 days and are additionally capped at 2,000 rows and 2 MiB of encoded audit fields. Age, row, and byte limits are conjunctive: crossing any limit removes the oldest eligible audits. Pending/claimed rows and current-intent terminal rows are never compacted. SQLite uses status/update indexes and performs a cheap aggregate boundary check before hydrating terminal rows.
- The owner lease is 90 seconds and consumers renew every 30 seconds. These are exported runtime constants, not application settings.

## Durable task-operation receipt invariants

- `(operation, identity)` is the durable replay key. Exact receipt lookup occurs before the pruning cutoff, so a retained sparse row remains authoritative behind that cutoff. Fingerprints bind one identity to one target/payload without persisting task content.
- Admission reserves one row and the full 32 MiB maximum exact result before domain dispatch. `pending` is in flight and must retain that reservation. `committed` and `persistence-pending` retain exact replay JSON with zero reserved bytes.
- A known retryable pre-commit execution failure becomes `retryable` with **zero** reserved result bytes while idle. Same-key redispatch changes it back to fully reserved `pending` inside the same storage transaction that rechecks 64 MiB/512-row capacity; domain work cannot start if reacquisition fails. Idle retryable identities therefore cannot consume all byte capacity or block unrelated mutations.
- A preflight exception occurs before domain dispatch, is always `committed: false`, and removes the admitted claim. Unknown exceptions from domain execution remain fully reserved and fail closed because their commit state cannot be proven.
- Retention is newest-first and bounded to 512 rows, 64 MiB retained storage, 64 recent unresolved rows, and a 24-hour unresolved age. Removing authority atomically advances `prunedThroughIssuedAt`; replay then fails closed as expired instead of silently re-executing. One exact task result cannot exceed 32 MiB.
- Potentially large results are conservatively estimated from task/tag/join/recurrence/reminder/cascade growth. The compact completion, update, and delete candidate is then serialized inside the domain storage transaction; rejection rolls all writes back and cannot become a post-commit oversize path.
- SQLite, sql.js, and Markdown enforce the same state/reservation combinations. Migration `0017_retryable_receipt_reservations` converts legacy retryable reservations to zero and deterministically removes stale, excessive, or over-capacity legacy authority while advancing the cutoff. Pending rows that survive migration remain fully reserved.

## SQLite Backend

`sqlite-backend.ts` wraps the `createQueries()` function from `src/db/queries.ts`. Each IStorage method maps directly to a Drizzle query. This is the default backend and handles all complex filtering via SQL.

Recent performance-oriented additions:

- `listTasksFiltered(filter)` supports SQL-side filtering for project, section, parent, status, priority, due-date, search text, tag sets, archived-project inclusion, and completion filters without forcing core services to fetch every task first.
- `listTasksByParent(parentId)` supports targeted child-task lookup without full task scans.
- `getTaskTagsByTaskIds(taskIds)` supports batched tag hydration for reminder and child-task flows.
- `runInTransaction(callback)` keeps multi-step writes such as task creation plus task/tag joins atomic.

## Markdown Backend

`markdown-backend.ts` stores data as `.md` files with YAML frontmatter in a directory tree:

```
data/
├── inbox/
│   ├── buy-groceries--id-<full-id-token>.md
│   └── plan-trip--id-<full-id-token>.md
├── projects/
│   └── my-project--id-<full-id-token>/
│       ├── _project.yaml
│       └── project-task--id-<full-id-token>.md
├── _tags.yaml
├── _settings.yaml
├── _templates.yaml
├── _reminders.yaml          # bounded, validated occurrence audit/retry state
├── _reminder_lease.yaml     # validated constant-size global owner lease
├── _operation_receipts.json # private atomic bounded replay authority; not user content
├── _plugins/
│   ├── pomodoro.yaml
│   └── permissions.yaml
├── _chat/
│   └── id-<full-session-id-token>.yaml
└── _task_meta/
    └── id-<full-task-id-token>.yaml
```

Key design decisions:

- In-memory indexes for reads; startup canonicalizes the selected physical vault before storing `basePath`, and every write-capable initialization or mutating `IStorage` call enters one reentrant per-vault write coordinator, acquires an atomic cross-process lock, discovers authoritative recognized paths, and refreshes only changed/deleted cached file generations before writing
- Task filenames, project directories, chat-session files, and task-metadata files use a lowercase base-32 encoding of the complete URL-safe record ID (tasks/projects retain a bounded readable slug). The encoding is injective even on case-insensitive filesystems; destination ownership is checked before publication, and any occupied mismatch fails closed without overwriting bytes
- YAML frontmatter keys sorted alphabetically for git-friendly diffs
- Uses the `yaml` package (not `js-yaml`) for parsing
- `markdown-utils.ts` handles YAML ↔ object conversion
- Task move/rename writes are fail-safe: the new file is written first, and the old file is removed only after a successful write
- Project deletion removes Junban task/metadata files but preserves unknown files, attachments, and nested `.git` state in the former project directory
- Task/tag lookup helpers mirror the SQLite targeted-query surface so core services can keep the same optimized code paths across both backends
- Duplicate task/project/tag IDs, duplicate non-null recurrence source identities, and dangling task-to-project, task-to-section, task-to-parent, or task-to-tag references are rejected during load/import instead of silently overwriting or dropping relationships
- `_chat/id-<full-session-id-token>.yaml` and `_task_meta/id-<full-task-id-token>.yaml` persist their owning IDs inside the YAML document. Unsafe IDs, duplicate ownership, and case-fold-equivalent occupied paths on Windows/macOS-like filesystems are rejected before disk writes/deletes
- Task comment and activity metadata writes verify that the task exists first. Exact comment/activity IDs have O(1) owner indexes for conflict-safe delete undo, and an outer composite transaction coalesces repeated task-frontmatter, task-sidecar, and relation-aggregate persistence. Empty task metadata files are removed so deleted records do not reappear after reload
- `_reminders.yaml` is a strict versioned occurrence aggregate, capped at 17,000 records and 32 MiB before every read/write. `_reminder_lease.yaml` is a separate strict state document capped at 2 KiB. Both participate in recognized-file capacity, case-fold ownership checks, changed-generation caching, the vault lock, touched-path journal, rollback/recovery, and migration snapshots. A 30-second renewal therefore journals and replaces only the constant-size lease, never occurrence history. A loaded v1 combined aggregate is atomically split on its next reminder write. Invalid, oversized, duplicate, or non-canonical state fails closed without rewriting evidence
- `_operation_receipts.json` is reserved system metadata persisted with the private atomic file path rather than a user-editable task algorithm. Version 3 enforces full reservation for `pending`, zero for idle `retryable`, and exact JSON for finalized rows; v1/v2 rows are normalized before retention. The aggregate remains subject to receipt row/byte and disk limits, but this one reserved metadata file is excluded from the 15,000 recognized-user-file mutation ceiling so replay authority can be finalized even at the ceiling

### Supported Markdown vault size and verified SQLite migration

Markdown vault mutations are supported through **15,000 recognized user-data Junban files per vault**. This is a total user-data file ceiling, not only a task-row ceiling: task Markdown, project metadata, chat sessions, task comment/activity metadata, plugin settings, and ordinary aggregate Junban metadata all consume the same allowance. The one reserved `_operation_receipts.json` system-authority file is excluded so receipt finalization cannot be blocked by the user-data count; it remains bounded by receipt and disk limits. Attachments, `.git`, and other unrecognized files do not count. SQLite remains uncapped.

The ceiling is evidence-based and deliberately conservative. A locked single-task mutation measured about 783 ms with 20,000 recognized task files, while 50,000 took about 1.95 seconds and exceeded the existing 1,000 ms transaction budget. A 15,000 user-record-file ceiling keeps the supported scan population 25% below the measured 20,000-task case and makes project/chat/metadata files consume that reserve rather than silently erode it. Reserving one bounded receipt-authority path does not make unbounded user growth legal. This safeguard avoids a complex watcher subsystem while retaining authoritative under-lock filesystem discovery.

Startup and reads do not reject an existing over-limit vault. Junban never deletes or truncates records to force the vault under the limit. Every ordinary mutation first refreshes the authoritative physical recognized-path set under the existing vault lock, then derives the user-capacity set by excluding only the reserved receipt-authority path. The journal transaction reserves every absent user-recognized destination before writing it; one-for-one canonical path replacements, writes to existing files, no-op deletions, and true deletions remain available at or above the ceiling so users can reduce usage. Durable receipt admission/finalization remains byte/row bounded and uses the same atomic private-file and recovery path without consuming a user slot. Any mutation that would add another user-recognized path beyond the ceiling is rejected with `MARKDOWN_VAULT_CAPACITY_EXCEEDED`. No-op deletions do not materialize absent user aggregates. Transaction rollback and event buffering prevent failed composite writes from publishing files or success events. Generic task imports use an exact unique-path projection under the same lock, retain their documented 10,000-row validation limit, and are **not** a vault migration mechanism.

Use only the dedicated migration command for Markdown-to-SQLite conversion:

```bash
# Installed CLI
junban storage migrate --source /absolute/path/to/vault --destination /absolute/path/to/new-junban.db --dry-run
junban storage migrate --source /absolute/path/to/vault --destination /absolute/path/to/new-junban.db

# Source checkout
pnpm cli -- storage migrate --source /absolute/path/to/vault --destination /absolute/path/to/new-junban.db --dry-run
pnpm cli -- storage migrate --source /absolute/path/to/vault --destination /absolute/path/to/new-junban.db
```

`--profile daily` or `--profile dev` may replace `--destination`; exactly one destination path/profile is required. The destination database, WAL, SHM, and rollback-journal (`-journal`) paths must all be absent at every check through atomic publication. There is no overwrite flag. Before reading source records, the command non-mutatingly checks canonical and legacy private recovery state plus private/shared locks, notices, and incomplete local transaction artifacts. Pending authenticated recovery, active or stale locks, incomplete transactions, and poisoned/ambiguous state are refused; close writers and open the vault normally so ordinary authenticated recovery completes first. The preflight never reclaims a lock, parses journal payload bytes, replays/cleans state, creates directories, repairs permissions, or otherwise changes the source. The command then reads the canonical source without recovery, directory creation, permission repair, legacy-path migration, or any other source write, and does not enforce the 15,000-file ceiling. A dry run inventories and checksums all records without creating destination files.

A real migration creates a private random sibling database, applies the current schema, and copies one SQLite transaction. It preserves task/subtask/recurrence IDs and timestamps; projects and parent relationships; tags and task-tag joins; sections; app settings including encrypted AI configuration values and chat titles; plugin settings and permissions; chat messages; templates; comments and activity history; task dependencies; daily statistics; AI memories; the currently retained reminder occurrence audit/retry rows; and the current global reminder owner lease. Reminder occurrences and lease rows are explicit inventory categories in the report. It then checks SQLite integrity and foreign keys and compares per-category inventories and normalized SHA-256 checksums. Before the final source reload/hash it acquires the same canonical private/shared writer lock selected by `JUNBAN_MARKDOWN_PRIVATE`; an active writer makes migration fail rather than wait or recover. The source remains record-read-only while that lock is held through the no-replace destination link and destination-parent fsync, closing the previous final-check/publication race. Chat IDs are planned so SQLite ID-order reads exactly preserve each Markdown message array and the Markdown latest-session rule (the first encountered session wins equal final timestamps); existing representable IDs remain unchanged, while collisions or fixed-ID orderings that make fidelity impossible abort before destination creation. All snapshot numeric values must be finite, and canonical hashing rejects non-finite or unsupported JSON values rather than converting them to `null`. Any pre-publication error removes authenticated temp/sidecar state and leaves both source and destination unchanged. A later invocation safely removes marker-authenticated pre-publication temp state left by a process crash.

After the link, Junban fsyncs the destination directory. Explicit filesystem/platform lack of directory fsync is reported as `directorySync: unsupported`; every real I/O failure throws typed `PUBLISHED_DURABILITY_UNCONFIRMED` and the command does **not** report migration success. The published database is never deleted. Its private random marker and temp hard link remain as authenticated verification authority. `junban storage status` validates and reports this pending state before normal SQLite bootstrap. After correcting the I/O problem, run `junban storage migrate --destination /same/path.db --verify` (or the same profile): it rechecks SQLite integrity, foreign keys, exact inventory and checksum through the retained inode, retries directory fsync, and only then clears retained state and reports confirmed migration. Do not start using, replace, or manually delete any member of this set while durability is pending.

Exact representation boundaries are reported in human and `--json` output:

- Markdown chat messages that have no persisted numeric message ID receive deterministic unused SQLite IDs chosen around retained IDs so per-session source order and Markdown's latest-session/tie semantics remain exact. Existing representable IDs and every other message field remain unchanged; impossible collision/order layouts fail closed.
- Markdown persists plugin permission values but no permission timestamp. SQLite stores those values in timestamped app-setting rows, so the command records the migration time for that metadata only.
- A chat YAML document with zero messages has no standalone domain row: both backends derive sessions from messages and SQLite has no session table. The report counts such files; no message is lost.
- Attachments, `.git` data, arbitrary unrecognized files, Markdown recovery journals, physical filenames/layout, and filesystem metadata are not `IStorage` records and are not embedded in SQLite. They remain unchanged in the source vault, which must be retained as a backup when those files matter.
- A Markdown app-setting key in SQLite's reserved `plugin_permissions:` keyspace cannot coexist faithfully with Markdown's separate permission category. Migration fails before publication rather than silently recategorizing it.

`junban storage status` reports the current count and prints this dedicated command, but does not migrate. If a capacity error occurs, do not delete arbitrary Markdown or recovery files. Stop other writers, copy the full vault, run the dry run and migration above, then start with `STORAGE_MODE=sqlite` and `DB_PATH` set to the published database. See [Troubleshooting](../guides/TROUBLESHOOTING.md) for recovery details.

### Measured changed-file refresh and touched-path amplification

Outer Markdown writes use a write-ahead journal for only the paths they may mutate. Before the first create, update, delete, task path change, directory change, or metadata rewrite, Junban records the original object type, bytes or verbatim symlink target, mode/owner/group, timestamps, and containing-directory metadata. A hash-bound ready record is synced before the mutation begins. Repeated writes to the same path reuse its first entry.

Each recognized file also has a cache entry containing device/inode identity, size, mtime/ctime, SHA-256, parsed value, and cache generation. Under the cross-process lock Junban enumerates recognized paths to detect additions/deletes, reuses unchanged generations without reading or parsing them, hashes metadata-changed files, and reparses only files whose bytes changed. Index integrity is revalidated before the callback. The cache is never authoritative over disk.

`pnpm measure:markdown-transactions` builds disposable 100/500/1,000/5,000/15,000-task vaults, adds unrelated 64 KiB attachments and `.git` data, and seeds the full 2,000-row representative terminal reminder history, dedicated lease file, and reserved receipt authority. It reads tasks, updates one task three times, and performs three lease renewals at 30-second clock intervals per size. The largest stress case has 15,000 task files plus the two already-existing user-counted reminder files and one physically scanned but capacity-exempt receipt file; these non-growing writes remain legal even though another user-recognized path would be rejected above the 15,000 creator ceiling. The executable budgets require history bytes to remain unchanged across renewals, renewal journal payload to stay lease-sized with at most four entries, at most one changed file to be parsed/hashed, targeted/full-list reads below 250 µs/100 ms, median task and renewal transactions below 1,000 ms, and task latency growth below `2 × sqrt(task-count growth)`. The pinned Ubuntu 22.04 performance CI job runs it with a 20-minute timeout and uploads the complete console artifact before running Playwright budgets. The table's “Recognized” column is the physical refresh scan population, not the user-capacity count. Linux x64 / Node v22.22.2 evidence from 2026-07-14:

|  Tasks | Recognized | Parsed / hashed | Single / list read |  Refresh | Task transaction median / max | 30s renewal median | Task / lease journal payload | History rewritten |
| -----: | ---------: | --------------: | -----------------: | -------: | ----------------------------: | -----------------: | ---------------------------: | ----------------: |
|    100 |        103 |           1 / 1 |    0.8 µs / 0.0 ms |   6.8 ms |                40.9 / 68.6 ms |            43.3 ms |                  555 / 187 B |                 0 |
|    500 |        503 |           1 / 1 |    0.6 µs / 0.0 ms |  22.5 ms |                58.7 / 61.8 ms |            58.4 ms |                  555 / 187 B |                 0 |
|  1,000 |      1,003 |           1 / 1 |    0.6 µs / 0.1 ms |  37.8 ms |                73.7 / 80.5 ms |            75.5 ms |                  555 / 187 B |                 0 |
|  5,000 |      5,003 |           1 / 1 |    1.0 µs / 0.3 ms | 173.5 ms |              225.0 / 230.4 ms |           230.0 ms |                  555 / 187 B |                 0 |
| 15,000 |     15,003 |           1 / 1 |    1.9 µs / 1.9 ms | 534.6 ms |              624.0 / 633.4 ms |           634.8 ms |                  555 / 187 B |                 0 |

Both task and lease operations journal four entries. Task payload remains one 555-byte task; lease renewal payload remains the 187-byte lease and never copies or rewrites the 807,149-byte / 2,000-row history aggregate. At 15,000 tasks, task and renewal medians retain 376.0 ms and 365.2 ms of the 1,000 ms budget respectively. Unrelated attachments and `.git` objects are neither cached as recognized records nor copied into recovery state. Timing budgets intentionally retain cross-machine headroom.

`pnpm measure:task-delete-undo` separately seeds realistic 15,000-task wide and deep hierarchies in Markdown and SQLite, deletes one root, restores the exact receipt, and replays the undo. Closure and parent-before-child order are iterative; Markdown derives one child map instead of scanning all tasks per child, comment/activity IDs use owner indexes, and repeated frontmatter/sidecar/relation writes are coalesced at the outer transaction. SQLite deletes the exact closure by depth in 500-row chunks inside the outer transaction, avoiding self-referential trigger recursion. Linux x64 / Node v22.22.2 evidence from 2026-07-14 used 89,999 counted hierarchy comparison work units in every shape (budget: below 100 million), completed without stack or trigger-depth failure, and retained exact atomic/idempotent restore:

| Markdown shape |  Delete |    Undo | Idempotent undo replay | Delete / undo journal entries | Receipt bytes |
| :------------- | ------: | ------: | ---------------------: | ----------------------------: | ------------: |
| Wide           | 141.8 s | 244.7 s |                  4.7 s |               15,001 / 30,001 |    16,919,694 |
| Deep           |  98.9 s | 216.9 s |                  3.8 s |               15,001 / 30,001 |    16,919,694 |

| SQLite shape | Delete |   Undo | Idempotent undo replay | Receipt bytes |
| :----------- | -----: | -----: | ---------------------: | ------------: |
| Wide         |  2.2 s | 11.2 s |                 10.0 s |    16,919,694 |
| Deep         |  3.1 s | 12.4 s |                 10.6 s |    16,919,694 |

The executable destructive budgets are 600 seconds each for delete/undo and 60 seconds for an exact idempotent undo replay, derived with more than 2× headroom over the slowest observed filesystem-heavy path; the algorithmic guard remains below 100 million comparison work units. Large private-vault deletes intentionally journal every removed file byte before unlink, while restores journal each absent final path and atomic temporary publication. The benchmark is therefore a scale-safety/atomicity boundary, not an interactive-latency target.

### Full-ID path migration

Vaults created by earlier builds may use `<title>-<last-six-id>.md` task filenames, slug-only project directories, `_chat/<sessionId>.yaml`, and `_task_meta/<taskId>.yaml`. Startup continues to load these recognized records. Chat/task metadata accepts the legacy array/object documents and derives ownership from the exact legacy filename while validating row IDs; new documents record `sessionId` or `taskId` explicitly. The next successful coordinated write migrates paths that exactly match a legacy derivation to full-ID canonical paths.

Every migration runs only after the coordinator has acquired the vault lock and attached the touched-path recovery journal. The canonical destination, legacy source, containing directories, and atomic replacement artifacts are journaled before mutation, so an operation failure or authenticated private-vault crash recovery restores the legacy names and bytes. Unknown project attachments stay in the old project directory; after project migration that directory has no `_project.yaml` and can be moved or removed manually when its retained files are no longer needed.

Migration never guesses ownership. An arbitrary noncanonical path remains loadable but is not automatically renamed. If a canonical task, project, chat-session, or task-metadata path is already occupied, its persisted ID must match the intended record; mismatches and unowned paths fail closed with existing bytes untouched. On Windows/macOS-like filesystems Junban also scans the owning metadata directory for case-fold-equivalent occupants before publishing. Thus legacy `abc.yaml` cannot be mistaken for owner `ABC`, while canonical `abc`/`ABC` encodings remain distinct. Case-sensitive Linux continues to load and transactionally migrate distinct legacy `abc.yaml` and `ABC.yaml` files. Resolve conflicts by preserving both records, inspecting persisted IDs, and choosing a unique correct owner before retrying. Markdown record IDs written through this backend must satisfy the existing 1–128 character URL-safe ID contract.

### Local file privacy and shared vaults

Before `MarkdownBackend` stores `basePath`, an existing vault is resolved with `fs.realpathSync.native()`. For an absent vault, Junban resolves the deepest existing parent to its native real path and appends normalized missing components. Windows identities are case-folded. macOS probes the target filesystem through an existing component so case-sensitive APFS volumes remain distinct; an inconclusive probe uses the normal case-insensitive macOS default. Linux paths remain case-sensitive unless the internal portability override is explicitly used by tests. Consequently a direct path, symlinked parent/vault alias, and case-only alias on an insensitive filesystem derive one physical identity, private recovery directory, and private/shared lock; distinct Linux `Vault` and `vault` directories do not.

The canonical root or existing-parent device/inode identity is retained. Recovery and lock acquisition re-resolve it before selection, immediately after exclusive lock creation, before owned pathname mutations, and at commit. Initialization creates an absent root only while holding that canonical lock and rejects a child that appears in the validation-to-`mkdir` interval instead of adopting it. A replaced root, redirected parent, ambiguous fold-equivalent directory, or changed owner/path identity fails closed before the operation callback. Root creation itself contains no data: if the process dies in the root-creation boundary, restart validates the empty real root and then replays the one canonical recovery state rather than guessing another alias.

Node server, CLI, and MCP Markdown storage defaults to private local permissions. On POSIX, Junban creates owned storage directories as `0700` and files as `0600`. After physical alias resolution, pathname validation walks every canonical existing ancestor through no-follow directory descriptors: each ancestor must be owned by root or the effective user, non-sticky group/other-writable parents are rejected, and sticky writable scratch roots such as `/tmp` are accepted only under the same ownership rule. Junban revalidates ancestor identity, owner, and mode at the end of each walk. Startup then opens and validates every recognized Junban directory/task/metadata path, checks effective-user ownership from the opened descriptor, and only then repairs modes. A foreign-owned, wrong-type, or symlinked recognized Junban-owned path fails before any mode changes; if a later repair fails, earlier modes are restored through the still-open descriptors. Unrecognized files in a user-selected vault are not chmodded.

Private modes make a Markdown vault portable between Junban and single-user editors, but not automatically readable by another OS account or group. For an intentionally shared vault, set `JUNBAN_MARKDOWN_PRIVATE=false` and manage the vault's group permissions, ACLs, and umask outside Junban. With that override, Junban still rejects symlinked owned paths but preserves umask-defined modes rather than forcing `0700`/`0600`. Sensitive and Markdown file updates are prepared in an unguessable, exclusively created, no-follow private sibling: all bytes and required mode/owner/group metadata are written and synced before close, then a same-directory atomic rename publishes the replacement and the parent directory is synced where supported. Existing destinations are protected before publication by a validated exclusive hard link or, where links are unavailable, a byte-for-byte metadata-preserving sibling copy. A pre-publish failure leaves the destination byte-identical, while a post-publish validation or sync failure atomically restores that backup; identity-verified temporary and backup files are cleaned only after the live replacement succeeds. Task data remains plaintext in either mode.

Windows does not implement POSIX mode/ownership semantics through Node's `chmod` APIs. Junban validates path types and rejects detected symlinks, while file ACLs continue to inherit from the selected directory and remain OS-managed; place the vault in a Windows profile directory with appropriate ACLs. Because Node cannot reproduce an existing shared tree's inherited NTFS ACLs exactly, an in-process shared-vault transaction against an existing Windows vault fails before its operation callback mutates storage. Use private per-user storage for transactional writes or perform externally managed shared-vault changes with an ACL-aware workflow.

### Transaction recovery and rollback guidance

Private Markdown transactions keep their marker and touched-path journal outside the vault's writable parent, under `$XDG_STATE_HOME/junban/markdown-recovery/` (defaulting to `~/.local/state/junban/markdown-recovery/`) or `%LOCALAPPDATA%/junban/markdown-recovery/` on Windows. The SHA-256 directory key is derived from the canonical physical identity path—not the user-entered alias—and each transaction uses independent 256-bit random identities. Thus all accepted aliases consult exactly one recovery state before one lock is acquired. For upgrade crash safety, a non-empty state directory keyed by the same configured path under the immediately preceding lexical scheme is owner/mode validated and atomically moved to the canonical key when the canonical directory is absent or empty; non-empty state at both keys is ambiguous and fails closed. On POSIX, the recovery root, vault state, transaction, and journal directories must be effective-user-owned `0700`; markers, records, ready records, and payloads must be regular effective-user-owned `0600` files with exact versioned schemas. A mismatch fails startup without moving or deleting unrelated live data.

Startup consults only this provenance-bound state. Predictable sibling names from older releases, including `<vault>.transaction-*`, `<vault>.rollback-*`, `<vault>.restore-*`, and `<vault>.failed-*`, are inert: Junban does not promote or clean them. After upgrading, inspect any such legacy siblings manually, compare them with the live vault, preserve anything needed, and remove them only when the live data is confirmed complete.

For each first touch, Junban writes any original regular-file bytes to a hashed payload, writes the exact path/type/metadata record, and atomically publishes a hash-bound ready record. Payload, records, ready record, journal directory, transaction-directory creation, and lock/notice parent entries are synced before the vault mutation starts. Records use vault-relative paths that are revalidated against the marker-bound resolved root. Rollback replays ready entries in reverse, precreates recorded parent directories, removes transaction-created paths, recreates deleted directories/files/symlinks, restores original bytes, ownership/group/modes/timestamps, and reapplies containing-directory metadata after child restoration. A partial record without a ready record is known to precede mutation and is ignored.

Every mutation helper tracks the changed live path and every containing vault namespace parent, including the vault parent when the root is created or removed. Before commit removes the marker, Junban fsyncs surviving changed regular files/directories and all tracked parents; deletes, renames, symlink changes, and `rmdir` are made durable through their parent directories where Node/the filesystem exposes directory sync. Replay performs the same live-file and directory sync before deleting transaction authority. Transaction-directory, lock, and shared notice removal then sync their own state parents, with the lock removed last.

Recovery format v2 therefore copies no untouched tree. New transactions do not create restore/failed-vault siblings. Version-1 authenticated full-tree state from the immediately preceding format remains recoverable for upgrade safety, but predictable legacy sibling names remain inert.

If an in-process operation fails and its rollback also fails, the `MarkdownBackend` instance is poisoned. The thrown `StorageError` retains both the original operation error and rollback error in an `AggregateError`, and every subsequent read or write is rejected. A successful reinitialization must first complete authenticated recovery before the instance can serve operations again; restarting creates the normal recovery boundary. This prevents a later write from being acknowledged against an index that startup recovery would discard.

Long-lived Markdown backends may have read indexes that predate another process's commit. Every write-capable initialization and mutating method therefore treats disk as authoritative. The synchronous coordinator first validates the retained physical identity, acquires the canonical per-vault lock, revalidates the root/parent to close the selection-to-lock gap, creates authenticated empty recovery state, validates the current vault, and advances the recognized-file generation cache before invoking a mutation. Cross-process additions, edits, renames, and deletes are reflected from disk; only changed bytes are reparsed. `runInTransaction()` owns the outer frame; ordinary writes and nested `runInTransaction()` calls inside its callback reuse the active lock and journal rather than deadlocking or creating an independently recoverable inner write. Partial updates merge against the latest row and current file path, and uniqueness checks run against the refreshed task set. Overlapping backends—even when one used a symlink or case alias—fail before mutation and may retry after commit or rollback. Rollback retains exclusive ownership through replay and cleanup, then refreshes in-memory indexes from restored disk without reparsing unchanged generations. Failed refreshes/mutations never publish events; core task events remain buffered until commit.

Private vault locks are exclusively created as authenticated `0600` files in the vault's hashed private recovery directory. A live owner causes another backend or process to fail closed. After a crash, startup accepts only the exact private lock schema and effective-user-owned recovery state, completes authenticated rollback when required, and removes the stale lock last. A malformed, replaced, foreign-owned, or ambiguous lock/recovery artifact is never used to select live data.

`JUNBAN_MARKDOWN_PRIVATE=false` uses a deliberately non-destructive crash strategy because a shared parent and shared files cannot provide effective-user provenance for every collaborator. Before any callback, the coordinator exclusively creates one fixed per-vault `.junban-shared-transaction.lock`; an overlapping Junban process fails before it writes. While active, Junban also creates an unguessable `.junban-shared-recovery-<id>.json` notice beside the vault that identifies the originating account's private journal. The fixed lock is removed last, only after commit or rollback and artifact cleanup are verified; a crash, rollback failure, or ambiguous commit cleanup retains the lock/notice for manual reconciliation.

In-process shared failures replay only touched entries and restore/verify owner/group, full mode bits (including setgid), timestamps, bytes, containing directories, and verbatim symlink targets. A touched object whose ownership/group cannot be reproduced fails before that object is mutated; a replay mismatch fails closed and poisons the backend. Unrelated attachments and `.git` state are not captured or changed. Startup treats a shared notice/lock as an untrusted stop signal: it leaves the live vault and private journal untouched and refuses to initialize. A planted notice can block startup but cannot select, move, or delete data. Preserve the live vault and originating journal, compare the touched paths, restore or merge manually, then remove the stop signal/state only after verification. Shared transactional writes against existing Windows vaults remain unavailable because Node cannot reproduce inherited NTFS ACLs exactly.

## Backend Selection

`src/bootstrap.ts` selects the backend based on the `STORAGE_MODE` environment variable:

| Value                | Backend         | Notes                                  |
| -------------------- | --------------- | -------------------------------------- |
| `"sqlite"` (default) | SQLiteBackend   | Faster queries, structured data        |
| `"markdown"`         | MarkdownBackend | Human-readable, git-friendly, portable |

`src/bootstrap-web.ts` always uses SQLite (no filesystem access in browser via sql.js WASM). In that graph, `createMutationTrackedStorage()` wraps `SQLiteBackend` and automatically marks tasks, projects, tags, relations, settings, plugin storage/permissions, chat, memories, templates, sections, comments, activity, stats, and changed reminder lease/occurrence writes dirty. This applies equally to UI APIs, core services, plugins, AI tools, and any other direct `IStorage` caller. Node SQLite and Markdown backends retain their native persistence behavior and are not decorated.

`STORAGE_METHOD_CLASSIFICATIONS` is the durability contract for that decorator. Its mapped type exhaustively classifies every `IStorage` call signature as `read`, `write`, or `transaction`; adding an interface method fails typecheck until its durability behavior is classified. Reads never dirty the image. A write that returns `MutationResult` dirties it only when `changes > 0`, while a successful command-style `void` write is defined to have changed state. Backend errors from atomic writes do not dirty unchanged state. Dirty notification happens after a successful write, so a notification failure is propagated after state may have changed and the durability operation must be retried rather than reported as successful.

Writes made through the decorated storage during `runInTransaction()` are accumulated. An empty transaction or a successful batch with zero affected rows stays clean, a rollback discards its pending dirty state, and an outer successful commit emits one dirty notification regardless of the number of nested writes. This relies on the `IStorage` transaction contract: an operation error must roll back its writes; a backend that cannot establish that guarantee must fail before invoking the operation or report its uncertain state as requiring recovery.

The packaged-runtime Vitest characterization boots this same graph, writes only to a per-test in-memory Tauri AppData mock, performs an acknowledged quit flush, then recreates and reloads the exported sql.js image. It does not use the Node `better-sqlite3` or Markdown backends.

## Related

- [DATABASE.md](DATABASE.md) — Drizzle schema, tables, migrations
- [CORE.md](CORE.md) — Services that consume IStorage (TaskService, ProjectService, TagService)

## 9+ remediation notes

- Browser/Tauri sql.js persistence now performs startup recovery for marked current-save crash windows. It validates a temp candidate and verifies its SHA-256/size against `junban.db.save-in-progress.json`, or accepts the ordinary backup proven by that same marker, before quarantining an invalid final DB. Stale/unmarked artifacts and retained pre-migration snapshots are preserved but never selected automatically; if no eligible current-generation candidate remains, startup fails closed instead of creating an empty or silently older replacement. Pending migrations retain one validated AppData backup for explicit rollback and immediately persist the migrated export before normal lifecycle startup. Web migrations also detect missing expected indexes before journaling a legacy current-schema database as complete.
- Markdown storage now persists project names on initial insert, rejects duplicate IDs and missing references during load/import, and task deletion recursively removes child tasks plus comments, activity, relations, and task/tag joins to match SQLite cascade behavior for supported fields. Private startup recovery accepts only exact, effective-user-owned transaction state from the private application-state directory; planted or legacy sibling artifacts are inert. Shared-vault interrupted transactions require non-destructive manual reconciliation.
- Task create/update/batch-update, completion cascades plus generated occurrences, restore, reorder, import, and destructive task/project/tag deletes write through `runInTransaction()` so failed composite mutations cannot leave partially applied SQLite or Markdown state. Events are buffered by core services until commit.
- Automatically generated occurrences persist `recurrenceSourceId` in SQLite and Markdown frontmatter. SQLite has a partial unique index and Markdown validates its in-memory/on-load index, enforcing at most one generated task for each completed source occurrence.

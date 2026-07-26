# Database & Storage Documentation

The database layer spans two directories: `src/db/` (SQLite-specific code including Drizzle ORM schema, queries, and migrations) and `src/storage/` (the storage abstraction layer with SQLite and Markdown backends). Together they implement Junban's local-first data architecture.

---

## Node database file privacy

Before `better-sqlite3` opens a file-backed database, Junban's Node server/CLI/MCP path prepares the database parent and file as private owned storage. POSIX defaults are `0700` for the database directory and `0600` for `junban.db`; existing owned paths are repaired, and `junban.db-wal` / `junban.db-shm` are repaired whenever present. Every existing ancestor is opened and identity-checked as a no-follow directory first, because final-component `O_NOFOLLOW` does not protect against an intermediate symlink. Non-sticky group/other-writable ancestors are rejected, while sticky temporary roots such as `/tmp` are allowed. The parent, database, WAL, and SHM are then opened without following final symlinks and preflighted before any mode is changed, and the database path is rechecked immediately after `better-sqlite3` opens it. Effective-user ownership is read from each opened descriptor before `fchmod`; foreign-owned paths are never repaired. A wrong-type, foreign-owned, symlinked, or untrusted-ancestor database/sidecar fails the whole preflight, and a later chmod failure restores earlier modes through descriptors that remain open. Failure to prepare a new path privately aborts startup before task data is written, while existing data remains in place.

These guarantees cover the Node `better-sqlite3` path, including packaged desktop's bundled Hono owner at AppData `ASF Junban/server/junban.db`. Packaged hosting authority is deliberately not a database table: strict native runtime config v2 and its separate full-admin token are private atomic AppData files, so hosting, port, token rotation, config generation, and OS autostart cannot be imported, restored, or overwritten through complete backup. Every file-backed cached connection also retains a private record in `<database>.live-connections/` from immediately before open until native close completes. The record binds a random owner/lease nonce to the PID and OS process-start identity; same-process callers share one record by reference count. Creation, removal, and containing-directory entries are synced. The internal direct-service sql.js harness uses mocked/origin-managed storage; packaged Tauri never opens the active database in the renderer and relies on the operating system's app-data controls plus the server authority/owner marker. On Windows, Node mode bits cannot replace NTFS ACL management; Junban uses safe Node path/type checks, closed file handles plus exclusive pathname creation, and ACL inheritance from the selected directory. The shared Node fsync policy skips only directory-handle fsync on Windows because Node cannot open a usable directory sync handle there. Ordinary database-authority, recovery, and staged Markdown-to-SQLite database files are still fsynced through read/write handles on Windows; POSIX retains read-only no-follow file handles, directory fsync, and its existing fail-closed errors. Sync-only opens never truncate or create the selected file. Administrators should place `DB_PATH` in a per-user directory with suitable ACLs.

## Database Schema

Defined in `src/db/schema.ts` using Drizzle ORM. Reminder delivery adds two durable coordination/audit tables alongside the existing application tables:

### `tasks`

| Column                 | Type              | Constraints                                                    |
| ---------------------- | ----------------- | -------------------------------------------------------------- |
| `id`                   | TEXT              | PRIMARY KEY                                                    |
| `title`                | TEXT              | NOT NULL                                                       |
| `description`          | TEXT              | nullable                                                       |
| `status`               | TEXT              | NOT NULL, default "pending", enum: pending/completed/cancelled |
| `priority`             | INTEGER           | nullable, 1-4                                                  |
| `due_date`             | TEXT              | nullable, ISO 8601                                             |
| `due_time`             | INTEGER (boolean) | default false                                                  |
| `completed_at`         | TEXT              | nullable, ISO 8601                                             |
| `project_id`           | TEXT              | FK -> projects.id, ON DELETE SET NULL                          |
| `recurrence`           | TEXT              | nullable                                                       |
| `recurrence_source_id` | TEXT              | nullable, unique when non-null; generated occurrence lineage   |
| `parent_id`            | TEXT              | FK -> tasks.id (self-ref), ON DELETE CASCADE                   |
| `remind_at`            | TEXT              | nullable, ISO 8601                                             |
| `sort_order`           | INTEGER           | NOT NULL, default 0                                            |
| `estimated_minutes`    | INTEGER           | nullable                                                       |
| `deadline`             | TEXT              | nullable, ISO 8601                                             |
| `is_someday`           | INTEGER (boolean) | NOT NULL, default false                                        |
| `section_id`           | TEXT              | FK -> sections.id, ON DELETE SET NULL                          |
| `created_at`           | TEXT              | NOT NULL, ISO 8601                                             |
| `updated_at`           | TEXT              | NOT NULL, ISO 8601                                             |

### `projects`

| Column        | Type              | Constraints                                         |
| ------------- | ----------------- | --------------------------------------------------- |
| `id`          | TEXT              | PRIMARY KEY                                         |
| `name`        | TEXT              | NOT NULL, UNIQUE                                    |
| `color`       | TEXT              | NOT NULL, default "#3b82f6"                         |
| `icon`        | TEXT              | nullable                                            |
| `parent_id`   | TEXT              | FK -> projects.id (self-ref), ON DELETE SET NULL    |
| `is_favorite` | INTEGER (boolean) | NOT NULL, default false                             |
| `view_style`  | TEXT              | NOT NULL, default "list", enum: list/board/calendar |
| `sort_order`  | INTEGER           | NOT NULL, default 0                                 |
| `archived`    | INTEGER (boolean) | NOT NULL, default false                             |
| `created_at`  | TEXT              | NOT NULL                                            |

### `tags`

| Column  | Type | Constraints                 |
| ------- | ---- | --------------------------- |
| `id`    | TEXT | PRIMARY KEY                 |
| `name`  | TEXT | NOT NULL, UNIQUE            |
| `color` | TEXT | NOT NULL, default "#6b7280" |

### `task_tags` (junction table)

| Column    | Type | Constraints                                 |
| --------- | ---- | ------------------------------------------- |
| `task_id` | TEXT | NOT NULL, FK -> tasks.id, ON DELETE CASCADE |
| `tag_id`  | TEXT | NOT NULL, FK -> tags.id, ON DELETE CASCADE  |
|           |      | PRIMARY KEY (task_id, tag_id)               |

### `task_relations` (junction table)

| Column            | Type | Constraints                                 |
| ----------------- | ---- | ------------------------------------------- |
| `task_id`         | TEXT | NOT NULL, FK -> tasks.id, ON DELETE CASCADE |
| `related_task_id` | TEXT | NOT NULL, FK -> tasks.id, ON DELETE CASCADE |
| `type`            | TEXT | NOT NULL, default "blocks", enum: blocks    |
|                   |      | PRIMARY KEY (task_id, related_task_id)      |

### `ai_memories`

| Column       | Type | Constraints                                                                     |
| ------------ | ---- | ------------------------------------------------------------------------------- |
| `id`         | TEXT | PRIMARY KEY                                                                     |
| `content`    | TEXT | NOT NULL                                                                        |
| `category`   | TEXT | NOT NULL, default "context", enum: preference/habit/context/instruction/pattern |
| `created_at` | TEXT | NOT NULL                                                                        |
| `updated_at` | TEXT | NOT NULL                                                                        |

### `plugin_settings`

| Column       | Type | Constraints            |
| ------------ | ---- | ---------------------- |
| `plugin_id`  | TEXT | PRIMARY KEY            |
| `settings`   | TEXT | NOT NULL, default "{}" |
| `updated_at` | TEXT | NOT NULL               |

### `app_settings`

| Column       | Type | Constraints |
| ------------ | ---- | ----------- |
| `key`        | TEXT | PRIMARY KEY |
| `value`      | TEXT | NOT NULL    |
| `updated_at` | TEXT | NOT NULL    |

### `task_templates`

| Column        | Type    | Constraints           |
| ------------- | ------- | --------------------- |
| `id`          | TEXT    | PRIMARY KEY           |
| `name`        | TEXT    | NOT NULL              |
| `title`       | TEXT    | NOT NULL              |
| `description` | TEXT    | nullable              |
| `priority`    | INTEGER | nullable              |
| `tags`        | TEXT    | nullable (JSON array) |
| `project_id`  | TEXT    | FK -> projects.id     |
| `recurrence`  | TEXT    | nullable              |
| `sort_order`  | INTEGER | default 0             |
| `created_at`  | TEXT    | NOT NULL              |
| `updated_at`  | TEXT    | NOT NULL              |

### `chat_messages`

| Column         | Type    | Constraints                                |
| -------------- | ------- | ------------------------------------------ |
| `id`           | INTEGER | PRIMARY KEY, auto-increment                |
| `session_id`   | TEXT    | NOT NULL                                   |
| `role`         | TEXT    | NOT NULL, enum: system/user/assistant/tool |
| `content`      | TEXT    | NOT NULL                                   |
| `tool_call_id` | TEXT    | nullable                                   |
| `tool_calls`   | TEXT    | nullable (JSON)                            |
| `created_at`   | TEXT    | NOT NULL                                   |

### `sections`

| Column         | Type              | Constraints                                    |
| -------------- | ----------------- | ---------------------------------------------- |
| `id`           | TEXT              | PRIMARY KEY                                    |
| `project_id`   | TEXT              | NOT NULL, FK -> projects.id, ON DELETE CASCADE |
| `name`         | TEXT              | NOT NULL                                       |
| `sort_order`   | INTEGER           | NOT NULL, default 0                            |
| `is_collapsed` | INTEGER (boolean) | NOT NULL, default false                        |
| `created_at`   | TEXT              | NOT NULL                                       |

### `task_comments`

| Column       | Type | Constraints                                 |
| ------------ | ---- | ------------------------------------------- |
| `id`         | TEXT | PRIMARY KEY                                 |
| `task_id`    | TEXT | NOT NULL, FK -> tasks.id, ON DELETE CASCADE |
| `content`    | TEXT | NOT NULL                                    |
| `created_at` | TEXT | NOT NULL                                    |
| `updated_at` | TEXT | NOT NULL                                    |

### `task_activity`

| Column       | Type | Constraints                                 |
| ------------ | ---- | ------------------------------------------- |
| `id`         | TEXT | PRIMARY KEY                                 |
| `task_id`    | TEXT | NOT NULL, FK -> tasks.id, ON DELETE CASCADE |
| `action`     | TEXT | NOT NULL                                    |
| `field`      | TEXT | nullable                                    |
| `old_value`  | TEXT | nullable                                    |
| `new_value`  | TEXT | nullable                                    |
| `created_at` | TEXT | NOT NULL                                    |

### `daily_stats`

| Column            | Type    | Constraints         |
| ----------------- | ------- | ------------------- |
| `id`              | TEXT    | PRIMARY KEY         |
| `date`            | TEXT    | NOT NULL, UNIQUE    |
| `tasks_completed` | INTEGER | NOT NULL, default 0 |
| `tasks_created`   | INTEGER | NOT NULL, default 0 |
| `minutes_tracked` | INTEGER | NOT NULL, default 0 |
| `streak`          | INTEGER | NOT NULL, default 0 |
| `created_at`      | TEXT    | NOT NULL            |

### `operation_receipts`

| Column                     | Type    | Constraints                                                        |
| -------------------------- | ------- | ------------------------------------------------------------------ |
| `operation`, `identity`    | TEXT    | composite primary key; durable replay identity                     |
| `identity_version`         | INTEGER | exactly 1                                                          |
| `issued_at`                | INTEGER | non-negative issuance milliseconds                                 |
| `fingerprint`              | TEXT    | target/payload digest; no task content                             |
| `state`                    | TEXT    | pending/retryable/persistence-pending/committed                    |
| `result_json`              | TEXT    | exact versioned replay envelope, nullable only before finalization |
| `result_bytes`             | INTEGER | non-negative encoded result bytes                                  |
| `reserved_result_bytes`    | INTEGER | 0–33,554,432                                                       |
| `created_at`, `updated_at` | TEXT    | ISO timestamps                                                     |

The state check requires `pending` to reserve exactly 33,554,432 bytes, idle `retryable` to reserve zero, and finalized rows to contain replay JSON and reserve zero. `idx_operation_receipts_retention` provides deterministic issuance/identity retention order.

### `operation_receipt_authority`

The single `task-mutations` row stores `pruned_through_issued_at` and `updated_at`. Once a receipt is removed, the monotonically increasing cutoff prevents an old identity from being treated as a fresh request after restart.

### `reminder_occurrences`

Durable retry/audit rows use deterministic IDs derived from task ID plus normalized UTC ISO milliseconds. There is no task foreign key: delivered and cancelled audit rows intentionally survive task deletion.

| Column              | Type    | Constraints                                                                 |
| ------------------- | ------- | --------------------------------------------------------------------------- |
| `id`                | TEXT    | PRIMARY KEY                                                                 |
| `task_id`           | TEXT    | NOT NULL                                                                    |
| `scheduled_at`      | TEXT    | NOT NULL, normalized UTC ISO milliseconds                                   |
| `status`            | TEXT    | pending / claimed / delivered / cancelled                                   |
| `claim_owner`       | TEXT    | nullable; required only while claimed, maximum 128 characters               |
| `claim_expires_at`  | TEXT    | nullable; required only while claimed                                       |
| `attempts`          | INTEGER | NOT NULL, non-negative                                                      |
| `next_attempt_at`   | TEXT    | NOT NULL                                                                    |
| `delivered_at`      | TEXT    | nullable; required only when delivered                                      |
| `delivered_channel` | TEXT    | nullable; required only when delivered, maximum 64 characters               |
| `last_error`        | TEXT    | nullable, sanitized and bounded to 1,000 characters                         |
| `created_at`        | TEXT    | NOT NULL                                                                    |
| `updated_at`        | TEXT    | NOT NULL                                                                    |
|                     |         | UNIQUE (`task_id`, `scheduled_at`) plus state-consistency CHECK constraints |

Indexes cover unique task/time identity, due scans, expired claims, owner-specific lost-response recovery, task/status reconciliation, and status/update-ordered terminal compaction. Terminal audit retention is shared with Markdown: eligible delivered/cancelled rows are kept for at most 90 days and bounded newest-first to 2,000 rows / 2 MiB, while pending/claimed and current-task-intent rows are never removed.

### `reminder_delivery_lease`

One row coordinates the global delivery owner. `scope` is constrained to the literal `global`; owner IDs are bounded to 128 characters. `expires_at`, `created_at`, and `updated_at` use normalized UTC ISO milliseconds. Lease duration is a fixed runtime policy, not a setting.

---

## Database Files

### `schema.ts`

**Path:** `src/db/schema.ts`
**Lines:** 139
**Purpose:** Drizzle ORM table definitions and constraints. Source of truth for the database schema.
**Key Exports:** `tasks`, `projects`, `tags`, `taskTags`, `taskRelations`, `pluginSettings`, `appSettings`, `taskTemplates`, `chatMessages`, `sections`, `taskComments`, `taskActivity`, `aiMemories`, `dailyStats`, `operationReceipts`, `operationReceiptAuthority`, `reminderOccurrences`, `reminderDeliveryLease` (Drizzle table objects)
**Key Dependencies:** `drizzle-orm/sqlite-core`
**Used By:** `src/db/client.ts`, `src/db/client-web.ts`, `src/db/queries.ts`, `src/storage/sqlite-backend.ts`

---

### `client.ts`

**Path:** `src/db/client.ts`
**Purpose:** Creates and caches a better-sqlite3 database connection with WAL mode and foreign keys enabled. Before open it acquires a durable cross-process live-connection lease; path switches, explicit close, test reset, graceful runtime disposal, and normal process exit close SQLite before durably releasing that lease.
**Key Exports:** `getDb(dbPath: string): BetterSQLite3Database<typeof schema>`, `closeDbConnection()`
**Key Dependencies:** `better-sqlite3`, `drizzle-orm/better-sqlite3`
**Used By:** `src/bootstrap.ts`, `src/db/migrate.ts`

---

### `client-web.ts`

**Path:** `src/db/client-web.ts`
**Purpose:** Creates an in-browser SQLite database using sql.js (WebAssembly) for the internal direct-service characterization graph. It resolves the bundled WASM asset and runs `PRAGMA integrity_check` before accepting persisted bytes so corrupt fixtures fail closed instead of being overwritten by an empty replacement.
**Key Exports:** `createWebDb(existingData?: Uint8Array): Promise<{ db, sqlite }>`
**Key Dependencies:** `sql.js`, `drizzle-orm/sql-js`
**Used By:** `src/bootstrap-web.ts`

Focused direct-runtime characterization uses this sql.js/Drizzle path. No active browser or packaged renderer selects it; packaged storage is owned by the bundled Hono/better-sqlite3 process. Vitest supplies only a Node-compatible location for the installed WASM asset.

---

### `queries.ts`

**Path:** `src/db/queries.ts`
**Lines:** 203
**Purpose:** Query factory that creates all CRUD operations for every entity type. Returns a plain object of query functions built on top of Drizzle ORM. Covers tasks, task-tags, projects, tags, plugin settings, app settings, chat messages, plugin permissions, and task templates. Task-ID reads/writes are split below legacy SQLite host-parameter limits; deferred exact hierarchy parents use batched `CASE task_id WHEN ... THEN parent_id` updates (three parameters per row) so cyclic delete undo does not degrade to one statement per task on better-sqlite3 or sql.js.
**Key Exports:**

- `createQueries(db): Queries` -- creates the full query object
- `Queries` -- the return type of `createQueries`

**Key Dependencies:** `drizzle-orm` operators (`eq`, `desc`, `inArray`, `and`, `lte`, `isNotNull`), `schema`
**Used By:** `src/storage/sqlite-backend.ts`

---

### `migrate.ts`

**Path:** `src/db/migrate.ts`
**Purpose:** Applies Drizzle-format migrations from the `migrations/` directory against a better-sqlite3 database. It checks integrity and foreign keys before migration and creates a validated consistent backup before mutating an existing file. Startup reads the strict SQLite `_journal.json` and exact journal-authorized SQL inventory once into a bounded immutable snapshot (512 migrations, 4 MiB per SQL file, 32 MiB aggregate), computes Drizzle-compatible SHA-256 hashes and statement splits, then uses no later filesystem reads. Both standard journal table schemas and every database journal row must be an exact canonical prefix. A populated legacy sql.js image with an absent or empty Drizzle journal can hand off only from a valid web prefix; a healthy Drizzle prefix may extend an older web prefix, while malformed, unknown, gapped, future, or conflicting states fail closed. After the validated backup, one `BEGIN IMMEDIATE` transaction re-reads all database journals, authorizes any handoff from that transaction-local state, writes bound journal values, and applies the same snapshot's suffix. Empty and healthy current Drizzle databases remain valid and idempotent. FK enforcement is disabled only around the migration transaction and is re-enabled with integrity/FK checks afterward. A resource, backup, handoff, or migration failure aborts startup and records a diagnostic rather than replacing existing data. It can be executed standalone via `pnpm db:migrate`.
**Key Exports:** `runMigrations(db, options)`
**Key Dependencies:** `drizzle-orm` SQL execution, `migration-backup.ts`
**Used By:** `src/bootstrap.ts`

---

### `migration-backup.ts`

**Path:** `src/db/migration-backup.ts`
**Purpose:** Creates validated Node SQLite snapshots with `VACUUM INTO`, lists/rotates the three newest migration backups, and restores only an operator-selected snapshot after all Junban processes are stopped. A per-database cross-process ownership lock serializes explicit restore, marker recovery, startup/open, and migrations. Startup creates a separate durable live-connection lease under that lock before open and retains it for the cached connection lifetime. Explicit restore holds the ownership lock while proving every recorded connection owner dead/stale or refusing on any live owner, eliminating the check/open and idle-open races. Restore then uses a durable marker to stage and validate the image, quarantine the main/WAL/SHM set, publish without live sidecars, sync state, validate, and clear the marker. Restore-lock and live-lease entry syncs use the shared Node policy: Windows omits only unsupported directory fsync, while POSIX still attempts it and propagates failures. Startup completes or rolls back an interrupted marked restore only after proving the previous lock and connection owners dead or stale.
**Key Exports:** `createNodeMigrationBackup`, `listNodeMigrationBackups`, `restoreNodeMigrationBackup`, `recoverInterruptedNodeRestore`, `withNodeRestoreLock`, `acquireNodeLiveConnectionLease`, `inspectNodeLiveConnectionLeases`, `getNodeRestoreLockPath`, `getNodeLiveConnectionLeaseDirectory`, `nodeMigrationRollbackCommand`

### `migrate-web.ts`

**Path:** `src/db/migrate-web.ts`
**Purpose:** Runs sql.js migrations in the internal browser-compatible characterization path by importing raw SQL strings (via Vite `?raw` imports), recording applied migrations in `__junban_web_migrations`, and applying only missing migrations. Existing current-schema databases without a journal are detected and recorded instead of rerunning DDL only after required tables, columns, and indexes are present; missing expected indexes keep the migration pending. Duplicate table/index/column DDL from a partially applied migration is skipped only when the target object already exists.
**Key Exports:**

- `hasPendingWebMigrations(sqlite)` -- non-mutating pending-migration check used before taking a persisted backup.
- `runWebMigrations(sqlite, options?): boolean` -- returns `true` when migrations or journal backfills changed the sql.js database; tests can inject a failure before a migration.
- `webMigrationIds: string[]` -- migration IDs derived from the same raw-SQL migration list used by `runWebMigrations()`; tests use this to guard parity with `src/db/migrations/*.sql`.

**Key Dependencies:** Raw SQL migration files
**Used By:** `src/bootstrap-web.ts`

---

### `persistence.ts`

**Path:** `src/db/persistence.ts`
**Purpose:** Legacy Tauri file persistence retained for direct sql.js characterization and one-time cutover compatibility. It defines the historical AppData image (`ASF Junban/junban.db`) and its generation-bound temp/ordinary-backup/save-marker protocol. The packaged renderer no longer invokes these functions: `src/desktop-server/storage-authority.ts` recovers an eligible historical generation once, then guards this namespace while the bundled server owns `ASF Junban/server/junban.db`. The old pre-migration snapshot remains explicit-recovery-only and is never selected for generic corruption.
**Key Exports:**

- `loadDbFile(): Promise<Uint8Array | null>`
- `saveDbFile(data: Uint8Array): Promise<void>`
- `restoreDbMigrationBackup(): Promise<void>` -- explicit, validated old-snapshot rollback; records a warning diagnostic

**Key Dependencies:** `@tauri-apps/plugin-fs`
**Used By:** `src/bootstrap-web.ts`

`src/application-lifecycle.ts` owns the internal direct-runtime sql.js dirty revision and exposes mutation reservation, `flush()`, quiesce/resume, host-only plugin lifecycle capabilities, and `dispose()`. `src/storage/mutation-tracked.ts` decorates the direct runtime's `SQLiteBackend`: every write and outer transaction performs a non-mutating acceptance reservation before invoking the backend, then classifies successful changed/command writes dirty after return or outer commit. A rejected reservation therefore never reaches SQLite. Quiescence exceptions are explicit capabilities wired only to supported plugin `onUnload()` storage/settings writes and cancellation-owned `onLoad()` storage/settings writes; neither is available through ordinary UI/API storage or other plugin operations. The reactivation capability expires as soon as `onLoad()` settles. Debounced and explicit writes share one serialized tail; a flush includes mutations that arrive during an older export, retries failures up to a bounded limit, and times out rather than claiming durability indefinitely. Failed revisions remain dirty for retry.

The internal direct runtime retains its joined sql.js preparation/disposal contract for focused tests. Active packaged quit/restart instead waits for renderer-local teardown, then Rust drains and stops the bundled server before process exit or restart; no renderer image flush participates. Fetch-mode Tauri dev uses its isolated source Hono process. Browser unload remains best effort. `tests/ui/api/direct-runtime.persistence.test.ts` characterizes the real `createWebDb()` path with a test WASM location, while corruption and historical temp/backup promotion remain in `tests/db/persistence.test.ts`; packaged authority has separate cutover, renderer-gate, sidecar, and Rust lifecycle suites.

---

## Storage Abstraction

### `interface.ts`

**Path:** `src/storage/interface.ts`
**Lines:** 222
**Purpose:** Defines the `IStorage` interface and all row types. Both SQLite and Markdown backends implement this interface, making the storage engine interchangeable.
**Key Exports:**

- Row types: `TaskRow`, `ProjectRow`, `TagRow`, `TaskTagJoin`, `PluginSettingsRow`, `AppSettingRow`, `ChatMessageRow`, `TemplateRow`, `SectionRow`, `TaskCommentRow`, `TaskActivityRow`, `DailyStatRow`
- `MutationResult` -- `{ changes: number }`
- `IStorage` -- the complete synchronous storage interface, including durable reminder lease/reconcile/claim/deliver/fail/diagnostic operations in addition to task and metadata groups

**Key Dependencies:** None (pure types)
**Used By:** Every service class in `src/core/`, `src/plugins/`, `src/ai/chat.ts`, `src/bootstrap.ts`, `src/bootstrap-web.ts`

---

### `sqlite-backend.ts`

**Path:** `src/storage/sqlite-backend.ts`
**Lines:** 209
**Purpose:** SQLite storage backend. Adapter that wraps `createQueries()` and satisfies the `IStorage` interface. Batch task insertion preserves ordinary parent-first rows directly, stages forward/self references as null when an exact restore has no valid insertion order, then applies the deferred parent IDs through bounded query-layer batches in the same transaction. This gives better-sqlite3 and sql.js identical cyclic-hierarchy restore behavior.
**Key Exports:** `SQLiteBackend` -- class implementing `IStorage`
**Key Dependencies:** `createQueries` from `src/db/queries.ts`, `IStorage` and row types from `src/storage/interface.ts`
**Used By:** `src/bootstrap.ts`, `src/bootstrap-web.ts`

---

### `markdown-backend.ts`

**Path:** `src/storage/markdown-backend.ts`
**Lines:** 791
**Purpose:** Markdown storage backend. Stores tasks as `.md` files with YAML frontmatter in a directory structure: `inbox/` for unassigned tasks, `projects/<name>/` for project tasks. Reads are served from in-memory indexes; writes update both index and disk. Also stores tags in `_tags.yaml`, settings in `_settings.yaml`, templates in `_templates.yaml`, plugin data in `_plugins/`, and chat history in `_chat/`.
**Key Exports:** `MarkdownBackend` -- class implementing `IStorage`
**Key Dependencies:** `node:fs`, `node:path`, `yaml`, `parseTaskFile`/`serializeTaskFile` from `markdown-utils.ts`, `StorageError`
**Used By:** `src/bootstrap.ts` (when `STORAGE_MODE=markdown`)

### Directory Structure (Markdown Mode)

```
<basePath>/
  inbox/              -- tasks without a project
    <slug>-<id>.md
  projects/
    <project-slug>/
      _project.yaml   -- project metadata
      <slug>-<id>.md  -- project tasks
  _tags.yaml          -- all tags
  _settings.yaml      -- app settings
  _templates.yaml     -- task templates
  _plugins/
    <pluginId>.yaml   -- plugin settings
    permissions.yaml  -- plugin permissions
  _chat/
    id-<full-session-id-token>.yaml  -- owned chat history
  _task_meta/
    id-<full-task-id-token>.yaml     -- owned comments and activity metadata
```

---

### `markdown-utils.ts`

**Path:** `src/storage/markdown-utils.ts`
**Lines:** 167
**Purpose:** Utility functions for the Markdown backend: YAML frontmatter parsing/serialization, string slugification, task filename generation, and bidirectional task file conversion.
**Key Exports:**

- `parseFrontmatter(content: string): { frontmatter, body }`
- `serializeFrontmatter(frontmatter, body): string`
- `slugify(str: string): string`
- `taskFilename(title: string, id: string): string`
- `parseTaskFile(content: string, projectId: string | null): { task, tagNames }`
- `serializeTaskFile(task, title, description, tagNames): string`

**Key Dependencies:** `yaml`
**Used By:** `src/storage/markdown-backend.ts`

---

## Migration System

Migrations are stored as SQL files in `src/db/migrations/`. Two migration approaches exist:

1. **Node.js (server/CLI/MCP and packaged desktop sidecar):** `migrate.ts` strictly snapshots the Drizzle-format journal and SQL files once, then applies that immutable in-memory snapshot transactionally through better-sqlite3.
2. **Internal browser-compatible characterization:** `migrate-web.ts` imports the SQL files as raw strings via Vite, tracks applied IDs in `__junban_web_migrations`, and applies only unapplied migrations against sql.js.

Both approaches apply the same SQL migrations to maintain schema consistency across environments. When adding a file under `src/db/migrations/*.sql`, also import and list it in `src/db/migrate-web.ts` so the sql.js path remains in lockstep with the Node/Drizzle path. `tests/db/migrate-web.test.ts` compares the sorted SQL migration filenames with the exported `webMigrationIds` derived from the web migrator's migration array, so the targeted migration tests fail if a SQL migration is added without the matching web import/list entry.

The packaged cutover publishes the complete legacy SQLite image before Node opens it. Because web migration authority lives in `__junban_web_migrations` while native authority lives in `__drizzle_migrations`, Node can perform a one-time journal handoff before native migration. The strict staged source/artifact `_journal.json` and exact SQL inventory are read once into an immutable bounded snapshot that defines canonical ID order, SHA-256 SQL hashes, `folderMillis`, and Drizzle-compatible statement bytes; migration execution never re-reads those files. Standard journal schemas and every row are validated as exact canonical prefixes. A populated database without verifiable authority fails before schema migration. An absent or empty native journal may recover from a valid web prefix after backup; a healthy native prefix may be equal to or extend an older web prefix, but shorter nonempty, malformed, gapped, future, unknown, and conflicting mixed states fail closed. After backup, `BEGIN IMMEDIATE` precedes a fresh read of both journals, and that transaction-local state alone authorizes bound handoff rows and application of the same snapshot's suffix. The transaction runs on the published server-owned generation, never the retained pre-cutover source/backup.

The web migrator also recognizes legacy current-schema databases and journals those migrations without rerunning already-applied DDL only when expected tables, columns, and indexes exist. If a characterized sql.js database was interrupted mid-migration before its journal row was written, duplicate table/index/column creation is treated as already applied only after verifying the target object exists, then the remaining statements continue. Each web migration is run in a transaction, with migration-declared `PRAGMA foreign_key_check` statements inspected before commit and full integrity/FK health checked before journaling success.

Packaged Tauri first commits or resumes the one-way historical-image authority cutover, then its bundled Node owner applies the ordinary better-sqlite3 migration/backup contract before authenticated readiness. Migration or backup failure aborts sidecar startup and leaves the renderer on native recovery; it never imports sql.js or publishes an empty replacement.

---

## See Also

- [STORAGE.md](STORAGE.md) — Concise reference for the IStorage interface and backend selection

## 9+ remediation notes

- Migration `0010_equal_the_call` rebuilds the affected SQLite tables to correct foreign-key actions that SQLite cannot alter in place. The Node migration wrapper first blocks databases that already have foreign-key violations, then disables foreign-key enforcement before Drizzle's transaction and re-enables/checks it afterward so populated child tables are not cascaded during table rebuilds. `projects.parent_id` and `tasks.section_id` now migrate to `ON DELETE SET NULL` parity with `src/db/schema.ts`.
- The same migration adds targeted indexes for task list/reminder hot paths, section lookups, comments, activity, chat sessions, tag reverse lookups, relation reverse lookups, and task-template project lookups.
- `runWebMigrations()` imports the same migration, wraps migration statements in a transaction, and verifies full index/FK parity for sql.js databases rather than relying only on table/column presence.
- Migration `0011_recurring_occurrence_identity` additively appends nullable `tasks.recurrence_source_id` and a partial unique index over non-null values. Existing rows remain byte-for-byte logical equivalents with `NULL` lineage; there is no backfill or task-table rebuild.
- Migration `0012_durable_reminder_delivery` additively creates `reminder_occurrences` and the fixed-scope `reminder_delivery_lease`. It does not rewrite tasks or delete prior reminder values. Existing reminders are materialized deterministically by reconciliation/task mutation, so overdue reminders catch up after sleep/startup without a migration-time clock dependency. Node and sql.js migrators apply and verify the same tables/indexes.
- Migration `0013_reminder_retention_indexes` additively creates the owner/claim and terminal/update indexes used by lost-response claim recovery and bounded audit compaction. It does not rewrite or eagerly delete rows during schema migration; the next ordinary reconciliation applies retention transactionally while preserving active/current-intent state.
- Migration `0014_task_creation_identity` adds durable creation identity/fingerprint columns and their uniqueness index.
- Migration `0015_operation_receipts` adds independent durable task-mutation replay rows and pruning authority. Migration `0016_receipt_reservations` adds the worst-case reservation column and upgrades unresolved legacy rows to fully reserved claims.
- Migration `0017_retryable_receipt_reservations` rebuilds the receipt table so idle `retryable` rows reserve zero while `pending` rows remain fully reserved. Before the rebuild it normalizes legacy state deterministically: invalid-timestamp/stale unresolved, more than 64 unresolved, rows beyond 512, and rows beyond 64 MiB are omitted newest-first, and the highest removed issuance advances the cutoff. Exact retained finalized replay JSON is not rewritten. Node SQLite and sql.js apply this same SQL; Markdown v3 performs equivalent load-time normalization for its versioned aggregate.

### Migration backup location, retention, and rollback

For Node/server/CLI/MCP SQLite, a pending migration against an existing database creates a consistent snapshot (including committed WAL state) under `<DB directory>/backups/` named `<database>.pre-migration.<UTC timestamp>.db`. The same backup is mandatory before the one-time legacy web-to-Drizzle journal handoff, including when the web journal already covers the full current migration set and no DDL remains. Junban validates the snapshot and retains the newest **three**. A current true-Drizzle schema does not rotate backups on every startup, and an idempotent rerun after handoff creates no new backup.

Stop every Junban process before restore. List and restore with the same explicit database path:

```bash
pnpm cli -- recovery list --db /absolute/path/to/junban.db
pnpm cli -- recovery restore /absolute/path/to/backups/junban.db.pre-migration.<timestamp>.db --db /absolute/path/to/junban.db
# Installed package: junban recovery list|restore ...
```

Explicit restore first exclusively creates `<database>.restore.lock.json`, before it examines any retained restore marker. The private JSON owner record binds the resolved database path to a process owner identity, per-acquisition nonce, PID, process-start identity/timestamp, lock-start timestamp, and operation purpose. While holding that lock, restore inspects `<database>.live-connections/*.lease.json`. Any live lease refuses restore before marker/database mutation; leases whose PID is dead or whose process-start identity proves PID reuse are safely reclaimed. Restore then validates integrity/FKs, stages a synced image, durably marks the operation, quarantines the main database and WAL/SHM sidecars as a recoverable set, publishes with no live sidecars, syncs and validates the result, and clears quarantine/marker state before releasing its lock.

`getDb()`, the full bootstrap open-plus-migration boundary, standalone migration, and direct marker recovery honor the same ownership lock. `getDb()` acquires its connection lease while that lock is still held and before `better-sqlite3` opens, so no restore can pass its lease check and race a later open. Migrations may re-enter the same-process ownership lock while their own connection lease remains held; restore checks leases, migration does not wait on them, so lock ordering has no cycle. A live ownership-lock holder is given only a bounded wait; if it remains live, startup records owner diagnostics and fails closed without reading the marker or opening SQLite. A dead PID, inactive same-process nonce, or mismatched process-start identity allows stale ownership-lock/lease reclamation. If the platform cannot obtain a process-start identity, a live PID remains live rather than being guessed stale. Malformed, replaced, wrong-path, or otherwise corrupt coordination records are preserved and block recovery/restore.

Server runtime disposal, one-shot CLI completion (including failures), path switches, explicit close/reset, and the normal Node exit hook close SQLite before removing the lease and syncing its directory on POSIX; Windows omits only that unsupported directory-handle fsync. A crash intentionally leaves a stale record; the next connection startup, explicit restore, or marked recovery proves PID/process-start staleness before removal. `recovery list` reports both active restore ownership and connection lease status without opening the target database. Never edit or manually delete `__drizzle_migrations`, a restore marker, ownership lock, live-connection lease, or restore artifact.

Packaged Tauri's one-way authority cutover retains the validated historical image at `ASF Junban/backups/desktop-authority-v1/junban.db.pre-cutover.db`, publishes the active database at `ASF Junban/server/junban.db`, and commits `server/storage-authority.json` before readiness. Both that marker and `server/explicit-recovery.json` retain separately named durable marker protocol `1`; bundled manifest/environment/messages/control use wire protocol `2`. Startup validates existing literal protocol-1 markers without rewriting them solely because the wire version changed. Automatic startup never selects the retained backup. The main-window recovery command validates the fixed backup/marker and requires explicit post-cutover data-loss confirmation. It then invokes a manifest-verified one-shot Node operation that awaits the exact contained-parent admission frame before acquiring the same `owner.lock.sqlite` exclusive process guard or performing any database mutation. A competing owner returns `OWNER_ACTIVE` unchanged. The operation writes a synced hash-bound protocol-1 transition marker, durably archives the exact current main/WAL/SHM generation, publishes the old image without live sidecars, and clears the recovery transition marker only after ordinary-file sync plus directory sync where supported. Ordinary-file fsync stays active on every platform, using read/write handles only on Windows and read-only handles on POSIX. Normal packaged/served startup resolves a pending transition under the guard before storage bootstrap by finishing the verified publication or restoring the complete archived generation; malformed or conflicting state fails closed. Internal direct-service migration snapshots and `restoreDbMigrationBackup()` remain a separate sql.js harness path.

Migration `0017` is **not** an application-binary downgrade-compatible schema: pre-0017 code attempts to give retryable rows a full reservation, which the new check rejects. To roll back this release, stop every Junban process and restore the validated pre-migration database/image using the Node or packaged-Tauri recovery procedure above before launching the older binary. The migration may intentionally discard stale/excess legacy unresolved authority and advance its cutoff; a post-migration database cannot reconstruct those rows. Never hand-edit the receipt table or lower the cutoff.

Migration `0011` is additive. Rolling application code back after a successful migration is safe because older code ignores the nullable column/index; removing them is unnecessary and SQLite cannot drop the column safely on older versions without a table rebuild. Do not edit existing task rows to synthesize lineage during rollout.

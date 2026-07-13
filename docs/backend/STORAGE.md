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

| Type                | Key Fields                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TaskRow`           | id, title, status (`"pending"` / `"completed"` / `"cancelled"`), priority, dueDate, recurrenceSourceId, parentId, sectionId, estimatedMinutes, actualMinutes |
| `ProjectRow`        | id, name, color, icon, parentId, isFavorite, viewStyle (`"list"` / `"board"` / `"calendar"`), sortOrder, archived                                            |
| `TagRow`            | id, name, color                                                                                                                                              |
| `SectionRow`        | id, projectId, name, sortOrder, isCollapsed                                                                                                                  |
| `TaskCommentRow`    | id, taskId, content                                                                                                                                          |
| `TaskActivityRow`   | id, taskId, action, field, oldValue, newValue                                                                                                                |
| `TaskRelationRow`   | taskId, relatedTaskId, type (`"blocks"`)                                                                                                                     |
| `DailyStatRow`      | id, date, tasksCompleted, tasksCreated, minutesTracked, streak                                                                                               |
| `TemplateRow`       | id, name, title, description, priority, tags, projectId, recurrence                                                                                          |
| `ChatMessageRow`    | sessionId, role, content, toolCallId, toolCalls                                                                                                              |
| `PluginSettingsRow` | pluginId, settings (JSON string)                                                                                                                             |
| `AppSettingRow`     | key, value                                                                                                                                                   |
| `MutationResult`    | changes (affected row count)                                                                                                                                 |

### Method Groups

| Group              | Methods                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tasks              | `listTasks`, `listTasksFiltered`, `listTasksByParent`, `getTask`, `getTaskByRecurrenceSourceId`, `insertTask`, `insertTaskWithId`, `updateTask`, `deleteTask`, `deleteManyTasks`, `updateManyTasks`, `listTasksDueForReminder` |
| Task-Tag Relations | `getTaskTags`, `getTaskTagsByTaskIds`, `listAllTaskTags`, `insertTaskTag`, `deleteTaskTags`, `deleteManyTaskTags`                                                                                                              |
| Projects           | `listProjects`, `getProject`, `getProjectByName`, `insertProject`, `updateProject`, `deleteProject`                                                                                                                            |
| Tags               | `listTags`, `getTagByName`, `insertTag`, `deleteTag`                                                                                                                                                                           |
| Sections           | `listSections`, `getSection`, `insertSection`, `updateSection`, `deleteSection`                                                                                                                                                |
| Task Comments      | `listTaskComments`, `insertTaskComment`, `updateTaskComment`, `deleteTaskComment`                                                                                                                                              |
| Task Activity      | `listTaskActivity`, `insertTaskActivity`                                                                                                                                                                                       |
| Task Relations     | `listTaskRelations`, `getTaskRelations`, `insertTaskRelation`, `deleteTaskRelation`, `deleteAllTaskRelations`                                                                                                                  |
| Daily Stats        | `getDailyStat`, `upsertDailyStat`, `listDailyStats`                                                                                                                                                                            |
| Templates          | `listTemplates`, `getTemplate`, `insertTemplate`, `updateTemplate`, `deleteTemplate`                                                                                                                                           |
| Chat               | `listChatMessages`, `insertChatMessage`, `deleteChatSession`, `getLatestSessionId`, `listChatSessions`, `renameChatSession`                                                                                                    |
| Plugin Settings    | `loadPluginSettings`, `savePluginSettings`                                                                                                                                                                                     |
| Plugin Permissions | `getPluginPermissions`, `setPluginPermissions`, `deletePluginPermissions`                                                                                                                                                      |
| App Settings       | `getAppSetting`, `setAppSetting`, `deleteAppSetting`                                                                                                                                                                           |
| AI Memories        | `listAiMemories`, `insertAiMemory`, `updateAiMemory`, `deleteAiMemory`; mutations return `MutationResult` so no-op writes remain clean                                                                                         |
| Transactions       | `runInTransaction`                                                                                                                                                                                                             |

## Shared backend contract

`tests/storage/storage-contract.ts` defines one reusable behavioral suite, invoked for both an in-memory migrated SQLite backend and a disposable Markdown vault by `tests/storage/storage-contract.test.ts`. It covers tasks/projects/tags/sections, templates, app and plugin settings/permissions, chat messages and session metadata, AI memories, transaction commit/rollback, recurrence-source uniqueness, affected-row counts, duplicate keys, missing references, and no-op/error atomicity. Backend-specific filesystem, SQL, privacy, and recovery tests remain separate. New `IStorage` implementations must pass this suite rather than copying backend-specific expectations.

The contract makes returned `TaskRow.description` a hydrated value for every task read surface, requires duplicate task-tag and AI-memory inserts to fail without replacing state, and defines chat-session deletion `changes` as the number of removed messages. These invariants match SQLite and are now enforced by Markdown as well.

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
│   ├── task-abc123.md
│   └── task-def456.md
├── projects/
│   └── my-project/
│       ├── _project.yaml
│       └── task-ghi789.md
├── _tags.yaml
├── _settings.yaml
├── _templates.yaml
├── _plugins/
│   ├── pomodoro.yaml
│   └── permissions.yaml
├── _chat/
│   └── <sessionId>.yaml
└── _task_meta/
    └── <taskId>.yaml
```

Key design decisions:

- In-memory indexes for reads; every mutating `IStorage` call enters one reentrant per-vault write coordinator, acquires an atomic cross-process lock, rebuilds authoritative project, task, and metadata indexes from disk, and only then snapshots or writes
- YAML frontmatter keys sorted alphabetically for git-friendly diffs
- Uses the `yaml` package (not `js-yaml`) for parsing
- `markdown-utils.ts` handles YAML ↔ object conversion
- Task move/rename writes are fail-safe: the new file is written first, and the old file is removed only after a successful write
- Task/tag lookup helpers mirror the SQLite targeted-query surface so core services can keep the same optimized code paths across both backends
- Duplicate task/project/tag IDs, duplicate non-null recurrence source identities, and dangling task-to-project, task-to-section, task-to-parent, or task-to-tag references are rejected during load/import instead of silently overwriting or dropping relationships
- Metadata filenames for `_chat/<sessionId>.yaml` and `_task_meta/<taskId>.yaml` must be URL-safe ID segments; unsafe path segments are rejected before disk writes/deletes
- Task comment and activity metadata writes verify that the task exists first; empty task metadata files are removed so deleted comments do not reappear after reload

### Measured full-tree transaction amplification

The current recovery design snapshots the complete Markdown vault before each outer write transaction. `scripts/measure-markdown-transaction-amplification.ts` builds disposable representative vaults, updates one task in three transactions per size, and reports copied-vault bytes relative to that task file. It never reads configured or development data.

Evidence measured on 2026-07-13 with Node v22.22.2, Linux x64, Intel i9-10850K; command: `pnpm exec tsx scripts/measure-markdown-transaction-amplification.ts`:

| Tasks/files | Vault bytes | Target bytes | Snapshot byte amplification | Median transaction | Max transaction |
| ----------- | ----------: | -----------: | --------------------------: | -----------------: | --------------: |
| 100         |      46,545 |          465 |                      100.1x |           116.9 ms |        209.7 ms |
| 500         |     234,045 |          465 |                      503.3x |           488.8 ms |        799.8 ms |
| 1,000       |     468,420 |          465 |                    1,007.4x |           797.5 ms |        905.9 ms |

The byte ratio is deterministic for these fixtures; timings are environment-specific and not a CI budget. This confirms approximately linear full-tree write amplification and a material large-vault cost. Milestone 3 records the evidence but deliberately does not introduce a journaling redesign; changing the authenticated recovery model requires a separately reviewed design and crash-consistency proof.

### Local file privacy and shared vaults

Node server, CLI, and MCP Markdown storage defaults to private local permissions. On POSIX, Junban creates owned storage directories as `0700` and files as `0600`. Before pathname-based private storage operations, Junban walks every existing ancestor through no-follow directory descriptors: each ancestor must be owned by root or the effective user, ancestor symlinks and non-sticky group/other-writable parents are rejected, and sticky writable scratch roots such as `/tmp` are accepted only under the same ownership rule. Junban revalidates ancestor identity, owner, and mode at the end of each walk. Startup then opens and validates every recognized Junban directory/task/metadata path, checks effective-user ownership from the opened descriptor, and only then repairs modes. A foreign-owned, wrong-type, or symlinked recognized path fails before any mode changes; if a later repair fails, earlier modes are restored through the still-open descriptors. Unrecognized files in a user-selected vault are not chmodded.

Private modes make a Markdown vault portable between Junban and single-user editors, but not automatically readable by another OS account or group. For an intentionally shared vault, set `JUNBAN_MARKDOWN_PRIVATE=false` and manage the vault's group permissions, ACLs, and umask outside Junban. With that override, Junban still rejects symlinked owned paths but preserves umask-defined modes rather than forcing `0700`/`0600`. Sensitive and Markdown file updates are prepared in an unguessable, exclusively created, no-follow private sibling: all bytes and required mode/owner/group metadata are written and synced before close, then a same-directory atomic rename publishes the replacement and the parent directory is synced where supported. Existing destinations are protected before publication by a validated exclusive hard link or, where links are unavailable, a byte-for-byte metadata-preserving sibling copy. A pre-publish failure leaves the destination byte-identical, while a post-publish validation or sync failure atomically restores that backup; identity-verified temporary and backup files are cleaned only after the live replacement succeeds. Task data remains plaintext in either mode.

Windows does not implement POSIX mode/ownership semantics through Node's `chmod` APIs. Junban validates path types and rejects detected symlinks, while file ACLs continue to inherit from the selected directory and remain OS-managed; place the vault in a Windows profile directory with appropriate ACLs. Because Node cannot reproduce an existing shared tree's inherited NTFS ACLs exactly, an in-process shared-vault transaction against an existing Windows vault fails before its operation callback mutates storage. Use private per-user storage for transactional writes or perform externally managed shared-vault changes with an ACL-aware workflow.

### Transaction recovery and rollback guidance

Private Markdown transactions keep backup and marker state outside the vault's writable parent, under `$XDG_STATE_HOME/junban/markdown-recovery/` (defaulting to `~/.local/state/junban/markdown-recovery/`) or `%LOCALAPPDATA%/junban/markdown-recovery/` on Windows. Each resolved vault path maps to a hashed directory and each transaction uses independent 256-bit random transaction and promotion identities. On POSIX, the recovery root, vault state, transaction, backup, and local staging directories must be effective-user-owned `0700`, and markers must be regular effective-user-owned `0600` files with the exact versioned schema. A mismatch fails startup without moving or deleting the live vault.

Startup consults only this provenance-bound state. Predictable sibling names from older releases, including `<vault>.transaction-*`, `<vault>.rollback-*`, `<vault>.restore-*`, and `<vault>.failed-*`, are inert: Junban does not promote or clean them. After upgrading, inspect any such legacy siblings manually, compare them with the live vault, preserve anything needed, and remove them only when the live data is confirmed complete.

For an authenticated private transaction, Junban copies the backup into an unguessable same-parent restore directory, moves the live vault to a separate unguessable failed-live path, and promotes the restore with a same-filesystem rename. Backup and restore copies preserve symlinks verbatim, including the exact text of relative targets. If promotion fails, Junban renames the original live tree back before reporting the failure. Recovery state is retained when safe restoration cannot complete; do not delete it until the live vault has been verified.

Private transaction backup and restore copies reapply each copied directory/file mode on POSIX; this avoids Node `fs.cp` directory-mode widening from making a successfully rolled-back private vault unusable on deterministic retry.

If an in-process operation fails and its rollback also fails, the `MarkdownBackend` instance is poisoned. The thrown `StorageError` retains both the original operation error and rollback error in an `AggregateError`, and every subsequent read or write is rejected. A successful reinitialization must first complete authenticated recovery before the instance can serve operations again; restarting creates the normal recovery boundary. This prevents a later write from being acknowledged against an index that startup recovery would discard.

Long-lived Markdown backends may have read indexes that predate another process's commit. Every mutating method therefore treats disk as authoritative. The backend's synchronous coordinator first acquires the per-vault lock, captures recovery state, validates the current vault, and rebuilds fresh project, task, tag, and metadata indexes before taking the in-process rollback snapshot or invoking the mutation. `runInTransaction()` owns the outer frame; ordinary writes and nested `runInTransaction()` calls inside its callback reuse the active lock and snapshot rather than deadlocking or creating an independently recoverable inner write. Partial updates merge against the latest row and current file path rather than replaying an obsolete row, and task ID plus non-null `recurrenceSourceId` uniqueness checks run against the refreshed task set. Overlapping backends fail before mutation and may retry after the owner commits or rolls back. Because rollback retains exclusive ownership through restore and cleanup, it cannot replace a later writer's committed vault. A failed refresh or mutation follows the same rollback path and never publishes events; core task events remain buffered until commit.

Private vault locks are exclusively created as authenticated `0600` files in the vault's hashed private recovery directory. A live owner causes another backend or process to fail closed. After a crash, startup accepts only the exact private lock schema and effective-user-owned recovery state, completes authenticated rollback when required, and removes the stale lock last. A malformed, replaced, foreign-owned, or ambiguous lock/recovery artifact is never used to select live data.

`JUNBAN_MARKDOWN_PRIVATE=false` uses a deliberately non-destructive crash strategy because a shared parent and shared files cannot provide effective-user provenance for every collaborator. Before metadata capture or backup for any mutation, the coordinator exclusively creates one fixed per-vault `.junban-shared-transaction.lock`; an overlapping Junban process fails before it writes. While the write is active, Junban also creates an unguessable `.junban-shared-recovery-<id>.json` notice beside the vault so another collaborating OS account can detect a crash even though it cannot read the first account's private application state. The fixed lock is removed last, only after commit or rollback and artifact cleanup are verified; a crash, rollback failure, or ambiguous commit cleanup retains the lock/notice for manual reconciliation. In-process transaction failures roll back using the transaction created by that process without applying private `0700` validation to the promoted shared root. On POSIX, setup captures every directory, regular file, and symlink before mutation. Rollback restores and verifies nested owner/group, full mode bits (including setgid), timestamps, and verbatim symlink targets plus symlink ownership before promotion. Setup fails before the operation callback if an object type or owner/group cannot be reproduced by the effective user; a rollback mismatch fails closed and poisons the backend. If startup finds a matching shared notice or an interrupted private marker, it treats the notice as an untrusted stop signal: it leaves the live vault, backup, notice, and staging paths untouched and refuses to initialize. A planted notice can therefore block shared startup but cannot select, move, or delete data. Preserve the live vault, copy it aside, compare it with the backup identified by the originating account, restore or merge manually, then remove the notice/transaction state only after verification. This fail-closed behavior avoids choosing one shared user's artifact as authoritative.

## Backend Selection

`src/bootstrap.ts` selects the backend based on the `STORAGE_MODE` environment variable:

| Value                | Backend         | Notes                                  |
| -------------------- | --------------- | -------------------------------------- |
| `"sqlite"` (default) | SQLiteBackend   | Faster queries, structured data        |
| `"markdown"`         | MarkdownBackend | Human-readable, git-friendly, portable |

`src/bootstrap-web.ts` always uses SQLite (no filesystem access in browser via sql.js WASM). In that graph, `createMutationTrackedStorage()` wraps `SQLiteBackend` and automatically marks tasks, projects, tags, relations, settings, plugin storage/permissions, chat, memories, templates, sections, comments, activity, and stats writes dirty. This applies equally to UI APIs, core services, plugins, AI tools, and any other direct `IStorage` caller. Node SQLite and Markdown backends retain their native persistence behavior and are not decorated.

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

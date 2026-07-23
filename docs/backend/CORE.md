# Core Module Documentation

The `src/core/` directory contains the heart of the Junban application: task management logic, service classes, event infrastructure, and data types. All files in this directory are framework-agnostic and shared by both the UI and CLI.

---

## Services

### `tasks.ts`

**Path:** `src/core/tasks.ts`
**Purpose:** The central task service -- handles all task CRUD operations, subtask hierarchy, batch operations, recurring task creation, and reminder queries. Both the UI and CLI use this module.
**Key Exports:**

- `TaskService` -- class with methods: `create`, `list`, `get`, `update`, `complete`, `delete`, `previewDelete`, `previewUndoUpdate`, `previewUndoDelete`, `undoCompletion`, `undoUpdate`, `undoDelete`, `completeMany`, `deleteMany`, `updateMany`, `restoreTask`, `reorder`, `getDueReminders`, `getChildren`, `listTree`, `indent`, `outdent`
- `TASK_CASCADE_RECEIPT_MAX_COUNT` -- shared 15,000-entry completion/update/delete undo task boundary
- `TASK_DELETE_TASK_TAG_MAX_COUNT` -- 1,500,000-entry task-tag join ceiling derived from 15,000 tasks × 100 tags
- `TASK_DELETE_SIDECAR_MAX_COUNT` -- shared 500,000-entry defensive ceiling for other delete sidecars; the 32 MiB body/result limit is authoritative and normally tighter
- `TASK_REMINDER_RECEIPT_MAX_COUNT` -- shared 500,000-entry defensive schema ceiling for exact completion/update reminder transitions; durable byte admission remains the tighter public boundary
- `validateTaskDeleteDelta()` -- canonical delete candidate/undo parser used before preview admission and exact deletion writes
  **Key Dependencies:**
- `IStorage` (storage interface), `TagService`, `EventBus`, `TaskFilter`, `filterTasks`, `sortByPriority`, `collectTaskHierarchyClosure`, `generateId`, `NotFoundError`, `getNextOccurrence`, `createLogger`
  **Used By:**
- `src/bootstrap.ts`, `src/bootstrap-web.ts`, `src/cli/commands/*.ts`, `src/plugins/api.ts`, `src/ai/tools/builtin/*.ts`, `src/ai/chat.ts`

Performance notes:

- `getChildren()` now uses backend-level parent queries instead of loading every task and filtering in memory.
- `getDueReminders()` hydrates tags only for due reminder rows instead of scanning all task-tag joins.
- `updateMany()` resolves shared tag names once per batch before applying tag assignments across tasks.
- Destructive hierarchy closure and stable parent-before-child ordering use iterative, linear-work map/stack traversal rather than recursion or repeated depth walks; the 15,000-wide/deep regression stays below 100 million counted comparison work units. Physical deletion receives that exact closure child-first; SQLite chunks it in 500-row transactions under the outer atomic operation so a deep hierarchy cannot exceed SQLite's recursive-trigger limit, while Markdown removes it in one iterative pass.
- Completion cascades likewise build one stable child map and use deterministic enter/exit frames: parents transition before descendants, while recurrence generation, exact deltas, and events retain child-before-parent exit order. Deep and wide 15,000-task application completion/undo paths therefore avoid JavaScript stack growth and repeated Markdown child scans. A 15,001-entry changed-task closure is rejected during application preflight or by the in-transaction core guard before the first task write; 15,000 remains accepted and keyed. Reminder occurrences are reconciled once after all completion writes in the outer transaction, not once per frame.
- Recurring completion constructs each just-created occurrence's known-empty comment/activity/relation snapshot directly and records batched exact reminder before→after transitions around the single reconciliation. The top-level delta retains every reminder row for each changed source/descendant, including cancelled or delivered rows that completion leaves unchanged, while generated snapshots retain deterministic-ID pending, claimed, cancelled, and delivered audit. Undo builds one authoritative task/parent/recurrence-owner map and fetches generated-occurrence tags, comments, activity, relations, and reminders in one batch per category before validating any write. It deletes only absent→present reminder rows created by that execution and restores pre-existing status, claims, attempts, retry timestamps/errors, delivery audit, and timestamps exactly after source-intent reconciliation. It performs no per-occurrence parent lookup or global reminder/relation scan, while preserving exact conflicts for edits, unexpected rows, children, replacement owners, tags, relations, and reminder state.
- Task create/update/batch-update, single and bulk completion with descendant cascades, restore, reorder, and destructive delete paths run through `IStorage.runInTransaction()` so SQLite and Markdown storage keep the same all-or-nothing behavior for composite mutations. Update receipts capture exact before/after reminder rows for every changed task, even when a row is unchanged. A same-millisecond update whose hydrated task and reminder rows are both unchanged returns `{ changedTasks: [], reminderOccurrences: [] }` and emits no update event; if reconciliation alone changes reminder authority, the delta retains an equal before/after task owner plus the changed reminder transition so undo remains exact and idempotent. `undoUpdate()` validates the complete task/tag/reminder snapshot before any write, restores task intent, reconciles once, and then restores exact prior claim, attempt, retry/error, delivery, and timestamp authority. Matching prior progress is idempotent; a concurrent reminder settlement conflicts without task reset or duplicate delivery. `completeMany()` uses one transaction for the entire requested ID list, including every recurrence insertion and child cascade; a missing task or any later write failure rolls back the full batch.
- Delete receipts capture exact parent-before-child task rows plus tag identities/joins, ordered comments, ordered activity/history, all affected relations, and exact before/after reminder sidecar transitions before the cascade. One shared delta validator runs on the non-mutating preview, the exact transaction-local recapture, and undo input. It rejects a 15,001st task or over-limit sidecar before deletion, events, or retained pending authority. Task-tag joins use the 1,500,000 ceiling (already above any byte-admissible minimally encoded receipt), while other sidecars retain a 500,000 defensive object-graph ceiling and all accepted durable bodies/results remain subject to the authoritative 32 MiB limit. Receipt bytes are validated inside the delete transaction before any row is removed. `undoDelete()` validates every existing/missing row first, restores the whole shared delta transactionally, accepts exact prior progress, and rejects extra or conflicting task-owned records without partial changes. Batch insertion temporarily nulls only internal parent edges whose parents have not been inserted, then restores those exact edges after all rows exist; this round-trips legacy or update-created cyclic closures on SQLite, sql.js, and Markdown without requiring a nonexistent parent-first order. Fresh restore avoids querying or clearing task-owned sidecars for still-absent task IDs, preserving bounded SQLite statement counts even for a 15,000-task receipt with more than 100,000 joins.
- Completion receipts capture the exact post-create generated recurrence snapshot, including full fields/tags, transaction-known empty comments/activity/relations, generated-ID reminder before/after transitions, and every source/descendant reminder row before and after reconciliation, whether changed or unchanged. Completion-state `updatedAt` uses the same arbitrary persisted string contract as `Task`/restore, so a receipt produced from legacy restored data remains valid undo input. Update and completion accept application-supplied exact-candidate validators. Completion invokes its validator inside the same storage transaction with both the compact completion receipt and the exact full-task result that a matching keyed undo will return; either size rejection rolls back status, generated task/tag/join/reminder writes, and events. Completion undo separately constructs its authoritative full-task result from the locked transaction snapshot after every ownership/conflict check and invokes the application result validator before its first delete/update. A task-body growth race after non-mutating preflight therefore returns pre-commit `IDEMPOTENCY_CAPACITY_EXCEEDED`, removes pending receipt authority, and publishes no undo writes/events. Update undo exposes its exact deduplicated before-task result through `previewUndoUpdate()` and returns those same snapshots after transactional validation/restoration. Completion undo removes a generated occurrence only while that complete snapshot still matches and no task names it as a parent. A direct child proves the whole child/subtask hierarchy is dependent, so undo conflicts before source state changes rather than deleting those tasks and their tags or sidecars. When the deterministic task ID is absent, undo also queries the unique `recurrenceSourceId`; any replacement owner or divergent non-reminder dependent state conflicts. Exact pre-existing reminder audit is not treated as execution-owned: it is validated and restored, while only reminder rows proven absent before this completion are removed. An absent identity with no conflicting dependents or replacement owner remains an idempotent undo step.
- Restore collisions, duplicate task relations, and relation cycles raise typed `ConflictError` failures before storage-specific constraint text can leak into application contracts.
- `completeMany()` returns one task for every requested ID in input order. The public application boundary allows at most 500 unique IDs for bulk complete, update, and delete and rejects duplicate IDs before calling `TaskService`; internal callers must preserve that precondition. Retrying a committed batch, including concurrent retries, returns the same ordered completed state without duplicate recurrence tasks or success events.
- Completing a recurring task records the generated task's `recurrenceSourceId` and derives a stable next-occurrence task ID from the source ID. It copies existing persisted tag IDs/colors/names directly rather than routing them through current new-input limits, so pre-limit tag identities survive recurrence. A completion transaction rechecks committed status and existing lineage before insertion, while storage enforces one generated child per source.
- Task create/complete/reorder events are buffered and emitted only after the containing storage transaction commits. Failed composite operations expose no success event.

Validation notes:

- Task `dueDate` accepts ISO datetimes or calendar-valid `YYYY-MM-DD` strings. Invalid date-only values such as impossible months or days are rejected before reaching storage.
- Task create/update tag lists accept at most 100 trimmed, non-empty names of at most 100 characters. This product bound is reused by Todoist, Junban JSON, text, direct, Hono, Vite, and generic-import schemas. A generic import is additionally capped at 10,000 tasks and 10,000 distinct normalized tag names across the whole payload. Receipt-only persisted task/tag schemas intentionally retain the older arbitrary-name contract and allow up to 500,000 tag snapshots (with the 32 MiB encoded request/result boundary normally much tighter), so update/completion/delete undo does not strand vaults that already contain 101 tags or 101-character names. External tag creation and task tag assignment remain strict.
- Task `remindAt` accepts ISO datetimes with an explicit UTC offset (including DST offsets) and is normalized to UTC ISO milliseconds in both the shared schema and `TaskService` write boundary. Create, edit/snooze, status changes, completion/recurrence, uncomplete, restore, and delete reconcile durable occurrence state in the same storage transaction. Returning to an exact cancelled task/time intent resets its retry/claim/error state; a matching delivered occurrence remains terminal.

---

### `reminder-delivery.ts`

**Path:** `src/core/reminder-delivery.ts`
**Purpose:** Transport-neutral coordinator for durable reminder ownership, due claims, completion, bounded retry, and diagnostics.

**Key exports:**

- `ReminderDeliveryService` -- uses an injectable clock and delegates every atomic transition to `IStorage`
- strict Zod inputs for owner acquire/renew/release, bounded due claim, delivered channel, and failure error
- fixed runtime policy constants: 90-second owner/claim leases, 30-second owner renewal cadence, 20-item default/100-item maximum batches, and 30-second exponential retry capped at one hour

`delivered()` is idempotent for an already delivered occurrence and conditionally clears only a task reminder that still matches the occurrence timestamp. `failed()` sanitizes errors before persistence and cancels an occurrence whose task/time became stale. `claimDue()` recovers the valid owner's unexpired committed claims before creating new claims, allowing a lost response to be retried without another attempt increment. A stale owner/claim returns typed `CONFLICT` through application operations. The service is wired into Node and direct sql.js application graphs; it has no UI or delivery-channel implementation. The frontend worker consumes this existing contract through `src/ui/api/reminders.ts`; native/web channel code does not bypass it.

---

### `import-execution.ts`

**Path:** `src/core/import-execution.ts`
**Purpose:** Validates a generic task import (maximum 10,000 rows), resolves or creates its projects/tags, inserts every task, and applies imported completion state in one synchronous storage transaction. This is not the Markdown vault migration path. Events are buffered until commit. Markdown imports preflight projected task files, new project metadata, and first-tag metadata against the locked authoritative recognized-file count before the first insert; capacity rejection is recognized structurally by stable `MARKDOWN_VAULT_CAPACITY_EXCEEDED` code across separate module instances and maps to canonical HTTP 409. On any later write failure SQLite rolls back the SQL transaction and Markdown restores its transaction snapshot, so a retry begins from the unchanged pre-import state; compensating best-effort deletes are not used.

---

### `app-settings.ts`

**Path:** `src/core/app-settings.ts`
**Purpose:** Application-service boundary for raw application settings. `AppSettingsService` owns generic-client key allowlisting, value validation, sensitive-value redaction, trusted raw writes, storage transactions, canonical write outcomes, and `setting:change` invalidations. Generic `setForClient` writes accept an injected post-commit durability hook and event publisher. The internal direct adapter injects the sql.js persistence flush; Node/Hono and Vite use the same async result contract with no external flush. A transaction failure propagates as the rollback/storage error and emits nothing. A later flush failure raises `PostCommitDurabilityError` (`committed: true`, `retryable: true`), retains the committed result/event, and lets an identical retry flush and return that result without another setting write. Dedicated authorized raw writers such as AI configuration remain separate from this bounded generic-settings adapter contract.

### `post-commit.ts`

**Path:** `src/core/post-commit.ts`
**Purpose:** Small service-level coordinator for settings/comments mutations that cross an external durability boundary. It serializes each service's mutations, retains committed results and invalidations after hook failure, replays an identical failed request without repeating storage work, and publishes queued invalidations only after a later hook succeeds. It does not wrap transaction failures, so callers can distinguish rollback from committed-but-pending durability.

### `task-comments.ts`

**Path:** `src/core/task-comments.ts`
**Purpose:** Application-service boundary for task comments. `TaskCommentService` owns content validation, task-existence checks, timestamps, transactional insert/update/delete behavior, canonical `{ commentId, changed }` outcomes, and privacy-preserving `comment:change` invalidations. Its injected post-commit hook is a no-op for Node/Hono and Vite but is the sql.js persistence flush in the internal direct adapter. Create/update/delete resolve and emit only after that hook succeeds. If the transaction rolls back, the original error escapes with no pending result or event. If only the flush fails, the committed result is retained; retrying the same mutation retries the flush and returns the original comment ID/outcome without another insert/update/delete. Hono, Vite inline, and direct-services adapters await this shared contract. The `createTaskComment` compatibility entry keeps the task route on the same service while route ownership is split.

---

### `projects.ts`

**Path:** `src/core/projects.ts`
**Lines:** 96
**Purpose:** Manages project entities (task groupings). Provides CRUD operations plus a `getOrCreate` convenience method and project archiving.
**Key Exports:**

- `ProjectService` -- class with methods: `create`, `list`, `get`, `getByName`, `getOrCreate`, `update`, `archive`, `delete`
  **Key Dependencies:**
- `IStorage`, `generateId`, `createLogger`
  **Used By:**
- `src/bootstrap.ts`, `src/bootstrap-web.ts`, `src/cli/commands/add.ts`, `src/cli/commands/list.ts`, `src/ai/tools/builtin/project-crud.ts`, `src/ai/chat.ts`

Delete operations run through `IStorage.runInTransaction()` because Markdown project deletion can rewrite multiple files/directories. Project create/update detects duplicate names and raises typed `ConflictError` failures before backend-specific unique-constraint errors.

---

### `tags.ts`

**Path:** `src/core/tags.ts`
**Lines:** 48
**Purpose:** Manages tag/label entities. Tags are automatically lowercased and trimmed. Provides `getOrCreate` for idempotent tag resolution.
**Key Exports:**

- `TagService` -- class with methods: `create`, `list`, `getByName`, `getOrCreate`, `delete`
  **Key Dependencies:**
- `IStorage`, `generateId`, `createLogger`
  **Used By:**
- `src/core/tasks.ts`, `src/bootstrap.ts`, `src/bootstrap-web.ts`, `src/ai/tools/builtin/tag-crud.ts`

Delete operations run through `IStorage.runInTransaction()` because Markdown tag deletion rewrites task metadata and tag indexes. Explicit tag creation normalizes and checks names first, raising typed `ConflictError` failures for duplicates.

---

### `templates.ts`

**Path:** `src/core/templates.ts`
**Lines:** 132
**Purpose:** Manages reusable task templates with `{{variable}}` substitution. Templates can be instantiated to create tasks with pre-filled fields.
**Key Exports:**

- `TemplateService` -- class with methods: `create`, `list`, `get`, `update`, `delete`, `instantiate`
  **Key Dependencies:**
- `IStorage`, `TemplateRow`, `TaskService`, `generateId`, `NotFoundError`, `createLogger`
  **Used By:**
- `src/bootstrap.ts`, `src/bootstrap-web.ts`

---

### `sections.ts`

**Path:** `src/core/sections.ts`
**Lines:** 108
**Purpose:** Manages project sections (groups of tasks within a project). Sections allow users to organize tasks into logical groups (e.g., "To Do", "In Progress", "Done" for board view).
**Key Exports:**

- `SectionService` -- class with methods: `create`, `list`, `get`, `update`, `delete`, `reorder`
  **Key Dependencies:**
- `IStorage`, `EventBus`, `generateId`, `NotFoundError`, `createLogger`
  **Used By:**
- `src/bootstrap.ts`, `src/bootstrap-web.ts`

Section delete and reorder use storage transactions so a thrown write cannot leave partially cleared task links or partially updated sort orders, and events remain post-commit.

---

### `stats.ts`

**Path:** `src/core/stats.ts`
**Lines:** 167
**Purpose:** Tracks daily productivity metrics and streaks. Records task creation/completion counts per day, tracks minutes worked, and calculates consecutive-day completion streaks.
**Key Exports:**

- `StatsService` -- class with methods: `recordTaskCreated`, `recordTaskCompleted`, `getToday`, `getStats`, `getCurrentStreak`, `getBestStreak`
  **Key Dependencies:**
- `IStorage`, `DailyStatRow`, `generateId`, `createLogger`
  **Used By:**
- `src/bootstrap.ts`, `src/bootstrap-web.ts`, `src/ai/tools/builtin/productivity-stats.ts`

---

## Application events

`EventBus` includes privacy-preserving invalidation events for settings, comments, AI sessions, and AI memories. Payloads contain identifiers/operation metadata, not setting values, comment text, or memory content. Settings/client and comment services publish through their post-commit coordinator, after both `IStorage.runInTransaction()` and any injected external durability hook succeed. A failed hook queues the invalidation for a successful retry; rolled-back work exposes no success event or pending committed result. Other application services retain their documented transaction-level event boundary.

## Logic

### `priorities.ts`

**Path:** `src/core/priorities.ts`
**Lines:** 22
**Purpose:** Priority metadata lookup and task sorting by priority. P1 (urgent) sorts first, null priority sorts last, with sortOrder as tiebreaker.
**Key Exports:**

- `getPriority(value: number)` -- returns priority metadata (label, color) for a numeric value
- `sortByPriority<T>(tasks: T[]): T[]` -- sorts tasks by priority then sortOrder
  **Key Dependencies:**
- `PRIORITIES` from `src/config/defaults.ts`
  **Used By:**
- `src/core/tasks.ts`

---

### `recurrence.ts`

**Path:** `src/core/recurrence.ts`
**Lines:** 45
**Purpose:** Calculates the next occurrence date for recurring tasks. Supports `daily`, `weekly`, `monthly`, `weekdays`, and `every N days/weeks` patterns.
**Key Exports:**

- `getNextOccurrence(recurrence: string, fromDate: Date): Date | null`
  **Key Dependencies:** None (pure function)
  **Used By:**
- `src/core/tasks.ts` (called when completing a recurring task)

---

### `filters.ts`

**Path:** `src/core/filters.ts`
**Lines:** 30
**Purpose:** Defines the `TaskFilter` interface and provides in-memory task filtering by status, project, tag, priority, date range, and text search.
**Key Exports:**

- `TaskFilter` -- interface with optional fields: `status`, `projectId`, `tag`, `priority`, `dueBefore`, `dueAfter`, `search`
- `filterTasks(tasks: Task[], filter: TaskFilter): Task[]`
  **Key Dependencies:**
- `Task` type from `src/core/types.ts`
  **Used By:**
- `src/core/tasks.ts`, `src/core/query-parser.ts`, `src/ai/tools/builtin/query-tasks.ts`, `src/cli/commands/list.ts`

---

### `query-parser.ts`

**Path:** `src/core/query-parser.ts`
**Lines:** 170
**Purpose:** Parses natural language query strings into `TaskFilter` objects. Recognizes priority, status, tags, projects, date ranges (overdue, due today/tomorrow/this week/next week), and arbitrary date expressions via chrono-node.
**Key Exports:**

- `ParsedQuery` -- interface: `{ filter: TaskFilter; remainingText: string }`
- `parseQuery(input: string, referenceDate?: Date): ParsedQuery`
  **Key Dependencies:**
- `chrono-node`, `TaskFilter`
  **Used By:**
- UI components (search/filter functionality)

---

## Operations

### `actions.ts`

**Path:** `src/core/actions.ts`
**Lines:** 148
**Purpose:** Factory functions that create `UndoableAction` objects for task mutations. Wraps complete, delete, update, and their bulk variants with undo/redo logic.
**Key Exports:**

- `createCompleteAction(api, task)` -- undo restores to pending
- `createDeleteAction(api, task)` -- undo re-creates the task
- `createUpdateAction(api, id, oldFields, newFields)` -- undo reverts fields
- `createBulkCompleteAction(api, tasks)` -- batch complete with undo
- `createBulkDeleteAction(api, tasks)` -- batch delete with undo
- `createBulkUpdateAction(api, tasks, newFields)` -- batch update with undo
  **Key Dependencies:**
- `UndoableAction`, `Task`, `UpdateTaskInput`
  **Used By:**
- UI components that perform undoable mutations

---

### `export.ts`

**Path:** `src/core/export.ts`
**Lines:** 74
**Purpose:** Exports lossy Task transfer data in three formats: structured JSON, CSV (spreadsheet-compatible), and Markdown (checkbox list). These formats are additive transfers, not complete Junban backups; use the separate authenticated Complete backup workflow for exact supported-record backup and restore.
**Key Exports:**

- `ExportData` -- interface: `{ tasks, projects, tags, exportedAt, version }` (lossy Task transfer envelope)
- `exportJSON(data: ExportData): string`
- `exportCSV(tasks: Task[]): string`
- `exportMarkdown(tasks: Task[]): string`
  **Key Dependencies:**
- `Task`, `Project`, `Tag` types
  **Used By:**
- UI settings/export views

---

### `import.ts`

**Path:** `src/core/import.ts`
**Lines:** 316
**Purpose:** Imports task data from multiple formats: Junban JSON exports, Todoist JSON exports, and Markdown/plain text. Provides format auto-detection and a preview step before committing imports.
**Key Exports:**

- `ImportedTask`, `ImportPreview`, `ImportResult`, `ImportFormat` -- types
- `detectFormat(content: string): ImportFormat`
- `parseJunbanJSON(json: string): ImportPreview`
- `parseTodoistJSON(json: string): ImportPreview`
- `parseTextImport(text: string): ImportPreview`
- `parseImport(content: string, format?: ImportFormat): ImportPreview`
  **Key Dependencies:**
- `zod` (schema validation), `parseTask` from `src/parser/task-parser.ts`
  **Used By:**
- UI import views

---

### `import-execution.ts`

**Path:** `src/core/import-execution.ts`
**Purpose:** Executes generic task imports in one storage transaction. Generic transport validation is capped at 10,000 task rows, 100 bounded tag names per task, and 10,000 distinct normalized tag names across the payload; it is not the Markdown vault migration path. Markdown capacity failures are recognized structurally by stable error `code` across separate module instances and propagate to the canonical HTTP 409 mapping; other write failures return a rolled-back import result.
**Key Exports:**

- `importTasksWithRollback(services, importedTasks): Promise<ImportResult>`
  **Key Dependencies:**
- `ImportedTask` / `ImportResult` types from `import.ts`
  **Used By:**
- `src/api/tasks.ts`
- `src/ui/api/tasks.ts`

---

## Infrastructure

### `event-bus.ts`

**Path:** `src/core/event-bus.ts`
**Lines:** 66
**Purpose:** Typed publish/subscribe event bus for task lifecycle events. Listeners are called synchronously; errors in listeners are caught and logged without crashing the app.
**Key Exports:**

- `EventMap` -- maps event names to payload types: `task:create`, `task:complete`, `task:update`, `task:delete`, `task:reorder`
- `EventName`, `EventCallback<E>` -- type helpers
- `EventBus` -- class with methods: `on`, `off`, `emit`, `clear`, `listenerCount`
  **Key Dependencies:**
- `Task` type, `createLogger`
  **Used By:**
- `src/core/tasks.ts` (emits events), `src/bootstrap.ts`, `src/bootstrap-web.ts`, `src/plugins/api.ts` (plugins subscribe), plugin lifecycle

---

### `undo.ts`

**Path:** `src/core/undo.ts`
**Purpose:** Undo/redo manager implementing the command pattern. Each mutation is wrapped as an `UndoableAction` with execute and undo methods. Stack depth is capped at 50.
**Key Exports:**

- `UndoableAction` -- interface: `{ description: string; execute(): Promise<void>; undo(): Promise<void> }`
- `UndoManager` -- class with serialized `perform`, token-aware `undoWithToken`/`redoWithToken`, convenience `undo`/`redo`, `undoAction(action)` for exact single-entry reversal, stack peeks/flags, and subscriptions. Undo/redo peek and await before moving an entry; rejection retains the exact source token and stack flags. `undoAction` finds one exact retained action by reference (using `findLastIndex`), undoes only that entry without disturbing unrelated newer entries, and moves it to redo only after its undo succeeds; it returns `null` when the action is no longer on the stack. Concurrent `perform()` calls for the same action instance join one in-flight execution. History is capped at 50 entries; when an entry is evicted or cleared and neither stack retains its action, `UndoManager` calls optional `discard()`, which releases the completion receipt, delta, and idempotency-key ownership.
  **Key Dependencies:** None
  **Used By:**
- `src/core/actions.ts` (creates undoable actions), UI components

Completion actions retain one receipt/delta/key owner per logical action. An ambiguous or retryable completion outcome replays through the retained action with the same key before exact undo is attempted, and concurrent execution/replay joins the same in-flight `perform()`. Same-session exact undo removes only generated work owned by that completion. After reload, UI-owned receipt authority is gone: the conservative fallback reopens the source task only and preserves generated occurrences.

---

### `nudges.ts`

**Path:** `src/core/nudges.ts`
**Purpose:** Pure-logic nudge evaluation. Defines nudge types (overdue_alert, deadline_approaching, stale_tasks, empty_today, overloaded_day) and evaluates them against current task state. No I/O — takes tasks and returns applicable nudges.
**Key Exports:**

- `NudgeType` -- union type of nudge categories
- `Nudge` -- `{ id, type, title, description, priority }`
- `evaluateNudges(tasks, today)` -- returns active nudges based on task state
  **Key Dependencies:** `types.ts`
  **Used By:**
- `src/ui/hooks/useNudges.ts`

---

### `errors.ts`

**Path:** `src/core/errors.ts`
**Lines:** 36
**Purpose:** Custom error classes and stable codes for domain-specific error handling: not found, validation, conflict, and storage errors.
**Key Exports:**

- `NotFoundError` -- typed `NOT_FOUND`, thrown when an entity (task, project, template) is not found
- `ValidationError` -- typed `VALIDATION_ERROR`, thrown for invalid input
- `ConflictError` -- typed `CONFLICT`, thrown for domain conflicts such as task-relation cycles
- `StorageError` -- thrown for storage operation failures, wraps the cause

Transport adapters map these codes to HTTP when needed. Domain services and application operations do not infer conflict semantics from error-message text.
**Key Dependencies:** None
**Used By:**

- `src/core/tasks.ts`, `src/core/templates.ts`, `src/storage/markdown-backend.ts`, `src/cli/commands/done.ts`, `src/cli/commands/edit.ts`

---

### `types.ts`

**Path:** `src/core/types.ts`
**Purpose:** Central type definitions and Zod validation schemas for core entities and shared API payloads: tasks, projects, tags, templates, bulk task operations, task reorder requests, and task relations.
**Key Exports:**

- `TaskStatus` -- Zod enum: `"pending" | "completed" | "cancelled"`
- `Priority` -- Zod number 1-4, nullable
- `CreateTaskInput` / `UpdateTaskInput` -- strict Zod schemas for new task creation/update
- `PersistedReceiptTaskSnapshotInput` / `PersistedReceiptTagSnapshotInput` -- bounded legacy-compatible schemas used only by exact mutation receipts
- `BulkTaskIdsInput` -- Zod schema for bulk task operations, requiring at most 500 non-empty task IDs
- `ReorderInput` -- Zod schema for task reorder payloads with non-empty ordered task IDs
- `AddTaskRelationInput` -- Zod schema for dependency relation creation, currently limited to `"blocks"`
- `Task` -- interface (id, title, description, status, priority, dueDate, dueTime, completedAt, projectId, recurrence, parentId, remindAt, tags, children, sortOrder, createdAt, updatedAt)
- `Project` -- interface (id, name, color, icon, sortOrder, archived, createdAt)
- `Tag` -- interface (id, name, color)
- `CreateTemplateInput` / `UpdateTemplateInput` -- Zod schemas
- `TaskTemplate` -- interface (id, name, title, description, priority, tags, projectId, recurrence, sortOrder, createdAt, updatedAt)
  **Key Dependencies:**
- `zod`
  **Used By:**
- Nearly every file in the project. The Hono task routes and Vite inline task middleware import the shared task operation schemas to keep bulk, reorder, patch, and relation validation aligned across runtime paths.

## 9+ remediation notes

- Create schemas keep creation defaults, but update schemas intentionally do **not** materialize defaults. PATCH-like callers must use `UpdateTaskInput`, `UpdateProjectInput`, and `UpdateTemplateInput` so omitted fields preserve existing values.
- `TaskService` normalizes and deduplicates tag names before task/tag writes. This prevents duplicate primary-key inserts from partially creating a task when a user supplies variants such as `Work`, `work`, and `WORK`.

# CLI Module Documentation

The `src/cli/` directory implements the Junban CLI companion tool. It uses Commander.js for command registration. Task/status commands share core services through `bootstrap()`; dedicated storage migration and recovery commands deliberately avoid active-storage bootstrap so they can validate explicit paths before opening data. Release builds also package the CLI as `junban-cli.tgz` for users who want the terminal client without installing the desktop app.

---

## Install the released CLI

The `junban-cli.tgz` asset on each GitHub release is a terminal client, not a desktop installer. Use **Node.js 22.x**, the release's tested runtime. On POSIX, download `junban-cli.tgz` from the release page, then install it without `sudo` into a per-user prefix:

```bash
# Run in the directory containing the downloaded release asset.
export JUNBAN_CLI_PREFIX="$HOME/.local/junban-cli"
npm install --global --prefix "$JUNBAN_CLI_PREFIX" ./junban-cli.tgz
export PATH="$JUNBAN_CLI_PREFIX/bin:$PATH"
export STORAGE_MODE=sqlite
export DB_PATH="$HOME/.local/share/junban-cli/junban.db"
junban list --json
```

`DB_PATH` expands to an absolute, stable per-user SQLite path; create a shell profile entry with the same `PATH`, `STORAGE_MODE`, and `DB_PATH` exports before using `junban` in new terminals. The final command creates or opens that CLI database and lists its tasks. Do not put the database in a temporary directory if you want it retained.

To upgrade, download the newer release asset and rerun the same `npm install --global --prefix "$JUNBAN_CLI_PREFIX" ./junban-cli.tgz` command. It replaces the CLI package but retains the database at `DB_PATH`. To uninstall only the CLI package while retaining data, run:

```bash
npm uninstall --global --prefix "$JUNBAN_CLI_PREFIX" asf-junban
```

The released CLI does **not** share a packaged desktop install's AppData database. Do not point it at the packaged desktop server database: that database has a single packaged/hosted owner. Keep the independent per-user CLI path above, or choose another dedicated absolute path that no other Junban process owns.

Source checkout scripts (`pnpm cli`) inject the **dev** profile. The installed `junban` binary uses `loadEnv()` **daily** defaults unless you override `JUNBAN_PROFILE`, `DB_PATH`, and related variables. Neither automatically shares packaged desktop or shared served-web authority storage.

Agent-oriented workflow (CLI vs MCP, discovery, safety) lives in the combined skill at [`.agents/skills/junban/SKILL.md`](../../.agents/skills/junban/SKILL.md).

---

## Architecture

The CLI registers commands first, then bootstraps the full application services (database, storage, task/project/tag services) only when an active-storage action runs. Help and version output do not initialize storage. **Legacy** human task handlers (`add`, `list`, `done`, `edit`, `delete`) are lazily imported for fast startup. **Registry** surfaces differ: static direct-command definitions and the `tools` / `tool call` commands are registered up front from a storage-free default ToolRegistry snapshot (so root help stays complete without opening a database); execution still bootstraps only when those actions run. Task and registry command completion and failure both run bootstrap-owned storage cleanup, closing better-sqlite3 and durably releasing its live-connection lease before the one-shot CLI exits. Catalog and exact-call paths additionally load and dispose plugins around execution.

```
CLI Entry (index.ts)
  |-> Build static registry direct-command plan (storage-free)
  |-> Commander.js parses argv
  |-> getServices() bootstraps storage + services only for active-storage actions
  |-> Storage migration/recovery handlers operate on explicit paths without bootstrap
  |-> Legacy handlers: lazy import, then services
  |-> Registry handlers: static definitions; direct-builtin or plugin-catalog runtime
```

---

## Files

### `index.ts`

**Path:** `src/cli/index.ts`
**Purpose:** CLI entry point. Registers commands with Commander.js and lazily bootstraps application services for active-storage actions. Legacy human task handlers are dynamically imported; registry direct commands are registered statically from the default ToolRegistry without opening storage.

**Key Exports:** None (side-effect: parses process.argv and executes commands)

**Key Dependencies:** `commander`, `bootstrap()` from `src/bootstrap.ts`, `APP_VERSION` from `src/config/defaults.ts`

**Used By:** Invoked directly via `pnpm cli`, or through the packaged `junban` binary from the release tarball.

**Registered Commands:**

- `junban add <description>` -- add a new task
- `junban list` -- list tasks with filters
- `junban done <id>` -- complete a task
- `junban edit <id>` -- edit a task
- `junban delete <id>` -- delete a task

`done`, `edit`, and `delete` accept generated URL-safe task IDs beginning with `-` directly as `<id>`; their documented options, excess-argument validation, and `--json` behavior are unchanged.

- `junban storage status [--json]` -- report the active backend's current count and ceiling; Markdown output points only to the dedicated migration command
- `junban storage migrate --source <vault> (--destination <new.db> | --profile <daily|dev>) [--dry-run] [--json]` -- read an explicit Markdown source without modification and migrate every representable record to absent/new SQLite; after `PUBLISHED_DURABILITY_UNCONFIRMED`, omit `--source` and add `--verify` to validate retained publication state and retry directory fsync
- `junban recovery list [--db <path>] [--json]` -- list retained SQLite migration snapshots plus any restore marker, ownership lock, and live/stale connection leases without bootstrapping application storage
- `junban recovery restore <backup> [--db <path>] [--json]` -- explicitly restore one operator-selected snapshot through the locked, durable main/WAL/SHM protocol

### Shared ToolRegistry surfaces

The CLI consumes the same `ToolRegistry` as MCP and in-app AI tools. Prefer live discovery over memorized inventories:

```bash
junban tools --json
```

Stdout is exactly one JSON document with `format: "junban-tool-catalog"` and `version: 1`. Each entry includes raw `name`, additive `origin` (`"builtin"` or `"plugin"`), raw `source` (`"builtin"` for core or the plugin ID), direct `command` or `null`, `commandUnavailableReason` (`dynamic-plugin-tool`, `reserved-command`, `ambiguous-alias`, `invalid-alias`, or `null`), `description`, and exact `inputSchema`. The additive `origin` field is part of the v1 catalog contract; consumers should tolerate additive fields as usual. Entries are sorted by raw name with a locale-independent Unicode lexicographic comparator. Do not hardcode a tool count in docs or agents—re-read the catalog after plugin changes.

Use `origin` for provenance and plugin filtering, while retaining `source` when the plugin ID is needed. `source === "builtin"` alone is not proof of core origin because `builtin` remains a compatible plugin ID. Core origin and direct aliases require both raw source `builtin` and an exact name in Junban's static built-in alias decision map; every other entry is `origin: "plugin"`, exact-call only, and reports `dynamic-plugin-tool`.

| Surface         | Example                                                        | Notes                                                 |
| --------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| Catalog         | `junban tools [--json]`                                        | Loads plugins so dynamic tools appear                 |
| Exact call      | `junban tool call create_task --input-json '{"title":"Ship"}'` | Always authoritative; works for built-ins and plugins |
| Direct built-in | `junban create-task --title "Ship" --priority 2`               | Kebab alias when catalog `command` is non-null        |

Direct aliases map `create_task` → `create-task`, `set_reminder` → `set-reminder`, `taskId` → `--task-id`, `remindAt` → `--remind-at`, and so on. Reserved human commands (`add`, `list`, `done`, `edit`, `delete`, `storage`, `recovery`, `tools`, `tool`, `help`) and reserved options (`help`, `version`, `json`, `input-json`) never become schema aliases. Ambiguous aliases are omitted for every colliding name; exact `tool call` remains available.

**Input grammar**

- Direct commands accept schema-derived kebab flags plus `--input-json <object>`.
- `--input-json` uses exact raw schema property names (`taskId`, not `task-id`).
- Arrays, objects, unions, and null-capable values belong in `--input-json` (or as JSON text when a flag is still exposed for them).
- Booleans are the exact tokens `true` / `false`. Do not repeat `--json` or `--input-json`. Do not supply the same property as both a flag and inside `--input-json`.
- Registry commands always emit JSON; `--json` is a compatibility no-op on those surfaces.

**Output grammar**

- Success: exactly one parsed/reserialized JSON document on **stdout**.
- Bootstrap, plugin, and diagnostic `console.log` / `debug` / `info` / `warn` output goes to **stderr** on registry surfaces so agents can `JSON.parse` stdout.
- Transport failures exit nonzero with `{ "error": string, "code": string }` (`TOOL_NOT_FOUND`, `VALIDATION_ERROR`, `TOOL_OUTPUT_INVALID`, `CLI_ERROR`, …).
- A tool body that embeds `{ "error": "..." }` is still transport success (same as MCP); inspect the payload before assuming domain success.

**Examples**

```bash
# Discover
junban tools --json

# Direct create + query
junban create-task --title "Review PR" --priority 2 --json
junban query-tasks --status pending --json

# Projects, tags, structured arrays via --input-json
junban create-project --name "Launch" --json
junban create-task --input-json '{"title":"Plan work","tags":["focus"],"projectId":"<project-id>"}'
junban list-tags --json

# Reminders (ISO-8601 instants)
junban set-reminder --task-id '<task-id>' --remind-at '2099-01-01T12:00:00.000Z'
junban list-reminders --filter upcoming --json

# Exact raw-name fallback (always works)
junban tool call complete_task --input-json '{"taskId":"<task-id>"}'

# Plugin tools are exact-call only after activation/permissions
junban tool call timeblocking__timeblocking_list_blocks --input-json '{"date":"2026-07-27"}'
```

Floating due dates use `YYYY-MM-DD`. Reminder and deadline fields use ISO timestamps. CLI human `--today` and process-local services use the **process-local** calendar day (MCP static today resources use UTC—see [MCP.md](MCP.md)).

**Plugin tools and packaging**

- `tools` and `tool call` await `pluginLoader.loadAll()`, then dispose plugins before closing storage on every path.
- Direct built-in commands bootstrap services but do **not** activate plugins.
- Plugin catalog entries report `origin: "plugin"`, `command: null`, and `commandUnavailableReason: "dynamic-plugin-tool"`. Filter on `origin`, then use `source` as the plugin ID; call plugin tools only via `junban tool call <scoped_name>`.
- `pnpm build:cli` / `junban-cli.tgz` bundle only first-party built-in plugins whose manifest declares the exact permission `ai:tools` (currently timeblocking). Community plugins are not shipped in the tarball; set an absolute `PLUGIN_DIR` when you need stable community discovery on the installed CLI.

**Cleanup**

Registry runners buffer success JSON until plugin dispose (when loaded) and storage close succeed. Cleanup failure prevents writing a buffered success document and exits nonzero with `CLI_ERROR`.

---

## Local storage permissions

Task commands bootstrap the same hardened Node storage path as the server and MCP process. On POSIX, the CLI creates/repairs the SQLite parent as `0700`, the database and WAL/SHM files as `0600`, and generated diagnostics/key files as `0600`. Markdown mode applies `0700`/`0600` to recognized Junban-owned roots and files unless `JUNBAN_MARKDOWN_PRIVATE=false` is explicitly selected for an externally managed shared vault. Sensitive final-path and ancestor symlinks are rejected, as are non-sticky group/other-writable private-path ancestors; sticky temporary roots remain supported. Existing data is not deleted when permission repair fails; correct ownership/permissions or choose a dedicated per-user path and retry.

Windows uses Node-supported path checks but inherits filesystem ACLs from the chosen directory; POSIX modes are not an NTFS ACL control. The CLI does not invoke platform shell permission commands.

## Storage capacity diagnostics

`junban storage status` bootstraps the selected backend and reports its path and current size. Markdown output reports user-recognized Junban files, the recognized task-file subset, the 15,000-file supported ceiling, remaining capacity, over-limit state, and the dedicated `junban storage migrate` command. The one bounded `_operation_receipts.json` system-authority path is physically validated but reserved/exempt from this user-capacity count. `--json` emits the same fields for diagnostics tooling. SQLite reports its task count and `ceiling: null`/`uncapped: true`.

Do not route vault conversion through Settings JSON import/export: generic import is capped at 10,000 tasks and omits storage categories. `storage migrate` does not bootstrap active storage. A new migration requires an explicit source plus either an explicit absent/new SQLite path or an explicit `daily`/`dev` destination profile; a retained durability retry uses the same destination/profile with `--verify` and no source read. It first runs a non-mutating source recovery/lock preflight, then uses an uncapped read-only Markdown loader, a private sibling temp database, one copy transaction, full inventory/checksum/integrity/foreign-key validation, a final source-stability/recovery-state read, atomic no-replace publication, and destination-directory fsync. Existing destination main/WAL/SHM/rollback-journal files are refused; `--dry-run` creates none. Pending authenticated Markdown journal, incomplete transaction, active/stale write lock, shared stop signal, or poisoned/ambiguous recovery state is refused before source records are read: close writers and open the vault normally so authenticated recovery completes first. `--json` emits the same source/destination counts, checksums, validation outcomes, directory-sync result, synthesized metadata, and exact non-record boundaries as human output.

Migrated categories are tasks/subtasks/recurrence identity, projects and hierarchy, tags and joins, sections, app and plugin settings, plugin permissions, chat messages and titles, templates, comments, activity history, dependencies, daily statistics, AI memories, and AI configuration stored in app settings. Existing IDs/timestamps are retained. Markdown messages with no numeric ID receive deterministic unused SQLite IDs; permission values receive a migration timestamp because Markdown has no permission timestamp. Empty chat documents have no standalone SQLite session row and are counted. Attachments, `.git`, unrecognized files, Markdown recovery/path layout, and filesystem metadata remain only in the unchanged source vault.

Repository invocation is `pnpm cli -- storage migrate ...`; installed packages use `junban storage migrate ...`. Stop other writers and back up the complete vault first. A real post-publication directory-fsync I/O failure is never swallowed: the command throws typed `PUBLISHED_DURABILITY_UNCONFIRMED`, leaves the valid destination intact, and retains private marker/temp hard-link authority. `junban storage status` detects and validates that state before ordinary SQLite bootstrap; run `junban storage migrate --destination <same.db> --verify` (or the same profile) to revalidate integrity/inventory/checksum, retry directory fsync, and clear the state. Explicitly unsupported directory fsync is reported as `unsupported`, not misreported as an I/O failure. Never delete the destination or retained marker/temp files manually.

## SQLite recovery commands

Recovery commands are intentionally separate from task commands and do not call `bootstrap()`. `recovery list` resolves the selected database path, reports retained snapshots under its `backups/` directory, and reports the durable restore marker, `<database>.restore.lock.json` ownership lock, and every `<database>.live-connections/*.lease.json` record with PID, process-start time, and current live/stale determination. It does not open the target SQLite database, reclaim coordination state, or run recovery.

`recovery restore` requires an explicit snapshot path and acquires the per-database cross-process ownership lock before examining any earlier marker. While holding that lock it refuses immediately if any cached better-sqlite3 connection has a live lease. Dead and PID-reused owners are reclaimed only after process/PID-start checks prove each lease stale. This closes both the startup-open race and the previously unguarded idle-open lifetime. Restore then validates the source, stages it beside the target, quarantines the existing main database and WAL/SHM sidecars as one recoverable set, publishes and syncs the new main image with no live sidecars, validates it, and clears marker/quarantine state before releasing the lock. A live ownership-lock holder still causes a bounded error containing PID/start/operation diagnostics. Corrupt ownership or lease records are preserved for operator inspection. Stop all Junban processes and copy the database set before use; do not delete lease files to force restore.

Repository invocation uses `pnpm cli -- recovery ...`; installed packages use `junban recovery ...`. Retained pre-migration images are never generic-corruption candidates because they may contain older schema and user data. Choosing one through `recovery restore` is an explicit rollback, after which normal startup reapplies pending migrations.

## Packaging

- `src/cli/index.ts` includes a Node shebang so the compiled entry can run as the `junban` binary.
- `pnpm build:cli` compiles the CLI and its imported backend modules to `dist-node/` using `tsconfig.cli.json`, copies database migrations, and bundles only first-party built-ins whose manifest includes exact `ai:tools` under `dist-node/plugins/builtin/<id>/` (Node 22 ESM `index.mjs` + rewritten `main`).
- `package.json` exposes `bin.junban` at `dist-node/cli/index.js` and includes only `dist-node/` in npm pack output.
- The release workflow builds, packs, installs, and smoke-tests `junban-cli.tgz` before uploading it to the GitHub release.
- MCP is **not** packaged inside `junban-cli.tgz`; agents launch it from a source checkout with `pnpm --dir /path/to/junban mcp` (see [MCP.md](MCP.md)).

---

### `commands/add.ts`

**Path:** `src/cli/commands/add.ts`
**Lines:** 39
**Purpose:** Handles the `add` command. Parses the natural language description through `parseTask()`, resolves the project (getOrCreate), creates the task, and prints a confirmation.

**Key Exports:** `addTask(description: string, services: AppServices, options?: AddOptions)`

**Key Dependencies:** `parseTask` from `src/parser/task-parser.ts`, `AppServices` from `src/bootstrap.ts`

**Usage:**

```bash
junban add "buy milk tomorrow p1 #groceries"
# Output: Created: buy milk P1 #groceries due 2/21/2026 [abc12345]

junban add "deploy to production" --json
# Output: { "id": "...", "title": "deploy to production", ... }
```

**Options:**

- `--json` -- output the created task as the sole JSON document on stdout; structured diagnostics go to stderr

---

### `commands/list.ts`

**Path:** `src/cli/commands/list.ts`
**Lines:** 71
**Purpose:** Handles the `list` command. Builds a `TaskFilter` from CLI options (today, project, tag, search) and displays matching pending tasks.

**Key Exports:** `listTasks(options: ListOptions, services: AppServices)`

**Key Dependencies:** `TaskFilter`, `Task` types, `AppServices`

**Usage:**

```bash
junban list
# Lists all pending tasks

junban list --today
# Lists tasks due today

junban list --project work
# Lists tasks in the "work" project

junban list --tag urgent
# Lists tasks tagged "urgent"

junban list --search "deploy"
# Searches tasks by title/description

junban list --json
# Output as JSON array
```

**Options:**

- `--today` -- filter to tasks due today
- `--project <name>` -- filter by project name
- `--tag <name>` -- filter by tag name
- `--search <query>` -- full-text search in title/description
- `--json` -- output as JSON on stdout; diagnostics remain on stderr. Recognized command failures emit one `{ "error": string, "code": string }` document and a nonzero exit.

---

### `commands/done.ts`

**Path:** `src/cli/commands/done.ts`
**Lines:** 24
**Purpose:** Handles the `done` command. Marks a task as completed by ID. Handles `NotFoundError` gracefully.

**Key Exports:** `doneTask(id: string, services: AppServices, options?: DoneOptions)`

**Key Dependencies:** `AppServices`, `NotFoundError`

**Usage:**

```bash
junban done abc12345
# Output: Completed: buy milk [abc12345]

junban done abc12345 --json
# Output: { "id": "...", "status": "completed", ... }
```

**Options:**

- `--json` -- output the bare completed `Task` as JSON (no internal `completionDelta`)

---

### `commands/edit.ts`

**Path:** `src/cli/commands/edit.ts`
**Lines:** 52
**Purpose:** Handles the `edit` command. Updates task fields by ID. Due dates are parsed through the NLP module. Requires at least one update option.

**Key Exports:** `editTask(id: string, options: EditOptions, services: AppServices)`

**Key Dependencies:** `UpdateTaskInput`, `NotFoundError`, `parseDate` from `src/parser/nlp.ts`

**Usage:**

```bash
junban edit abc12345 --title "buy organic milk"
# Output: Updated: buy organic milk [abc12345]

junban edit abc12345 --priority 2
# Sets priority to P2

junban edit abc12345 --due "next friday"
# NLP-parsed due date

junban edit abc12345 --description "From the farmer's market"
```

**Options:**

- `--title <title>` -- new title
- `--priority <p>` -- new priority (1-4)
- `--due <date>` -- new due date (natural language supported)
- `--description <desc>` -- new description
- `--json` -- output the bare updated `Task` as JSON (no internal `updateDelta`)

---

### `commands/delete.ts`

**Path:** `src/cli/commands/delete.ts`
**Lines:** 21
**Purpose:** Handles the `delete` command. Permanently removes a task by ID.

**Key Exports:** `deleteTask(id: string, services: AppServices, options?: DeleteOptions)`

**Key Dependencies:** `AppServices`

**Usage:**

```bash
junban delete abc12345
# Output: Deleted: buy milk [abc12345]

junban delete abc12345 --json
# Output: { "deleted": true, "id": "...", "title": "buy milk" }
```

**Options:**

- `--json` -- output as JSON

---

### `formatter.ts`

**Path:** `src/cli/formatter.ts`
**Lines:** 27
**Purpose:** Terminal output formatting for parsed tasks. Formats a `ParsedTask` into a human-readable summary with due date, priority, tags, and project.

**Key Exports:** `formatTaskSummary(task: ParsedTask): string`

**Key Dependencies:** `ParsedTask` from `src/parser/task-parser.ts`

**Used By:** Currently available but not directly referenced by command handlers (they format inline).

## 9+ remediation notes

- `junban edit --priority` validates priority values before calling core services. Only integers 1 through 4 are accepted; invalid strings such as `urgent` fail with a CLI error instead of producing `NaN` at a lower boundary.

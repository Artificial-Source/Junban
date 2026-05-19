# CLI Module Documentation

The `src/cli/` directory implements the Junban CLI companion tool. It uses Commander.js for command registration and shares the same core services as the UI through the `bootstrap()` function. Built packages expose the `junban` binary from `dist-node/cli/index.js`.

## Start Here

- Task-focused usage guide: [`../../how-to/use-cli.md`](../../how-to/use-cli.md)
- Runtime/bootstrap context: [`../../guides/ARCHITECTURE.md`](../../guides/ARCHITECTURE.md)
- Canonical docs map: [`../../README.md`](../../README.md)

---

## Architecture

The CLI bootstraps the shared application services (database, storage, task/project/tag/template/stats services) through the Node compatibility facade in `src/bootstrap.ts` and then dispatches to command handlers via Commander.js. Each command handler is lazily imported for fast startup.

```
CLI Entry (index.ts)
  |-> bootstrap() -- initializes storage + services
  |-> Commander.js parses argv
  |-> Dispatches to command handler
  |-> Handler uses services (taskService, projectService, etc.)
```

The long-lived Node runtime owner in `src/backend/node-runtime.ts` is primarily for app/server/MCP plugin lifecycle coordination; the CLI keeps using `bootstrap()` directly because its commands are short-lived and do not currently own shared plugin startup/shutdown.

---

## Files

Invocation note: the examples below use the repository script form (`pnpm cli ...`) because that is the default contributor workflow in this repo. If you installed the CLI as `junban`, the same commands work without the `pnpm cli` prefix. The package `bin` field maps only the user CLI command, `junban`, to `dist-node/cli/index.js`; MCP packaging is a separate entrypoint and is not part of CLI installation.

### Package Build

`pnpm build:cli` runs `scripts/build-cli.mjs`, which compiles the CLI dependency graph with `tsconfig.cli.json` into `dist-node/`, copies `src/db/migrations/` to `dist-node/db/migrations/`, verifies the CLI shebang, and marks the entrypoint executable on Unix-like systems. The migrations copy is required because `src/db/migrate.ts` resolves migration files relative to its compiled module location.

The main `pnpm build` command runs `pnpm typecheck`, then `pnpm build:cli`, then `vite build`. Keeping CLI output in `dist-node/` prevents Vite's frontend `dist/` output from deleting the packaged `junban` binary.

The release workflow packs this output as `junban-cli.tgz`, smoke-tests a global install from that tarball, and uploads it to GitHub Releases. Users can install that release asset by URL without an npm account or npm registry publish; the Linux install helper can also install the same tarball when invoked with `--with-cli` or when the user accepts the interactive CLI tools prompt. npm registry publishing remains a separate future distribution channel.

### `index.ts`

**Path:** `src/cli/index.ts`
**Purpose:** CLI entry point. Registers all commands with Commander.js and lazily bootstraps the application services only when a command runs. Each command handler is dynamically imported to minimize startup time and keep `--help`/`--version` independent from database startup. Runtime options are applied before the first lazy `bootstrap()` call.

**Key Exports:** None (side-effect: parses process.argv and executes commands)

**Key Dependencies:** `commander`, `bootstrap()` from `src/bootstrap.ts`

**Used By:** Invoked in-repo via `pnpm cli <command>` or as `junban <command>` when installed as a binary

**Registered Commands:**

- `junban add <description>` -- add a new task
- `junban list` -- list tasks with filters
- `junban show <id>` / `junban get <id>` -- show task details
- `junban done <id>` -- complete a task
- `junban reopen <id>` -- reopen a completed or cancelled task
- `junban cancel <id>` -- cancel a task
- `junban edit <id>` -- edit a task
- `junban delete <id>` -- delete a task
- `junban projects <subcommand>` -- list, create, edit, archive, and delete projects
- `junban tags <subcommand>` -- list, create, and delete tags
- `junban templates <subcommand>` -- list, create, edit, delete, and instantiate task templates
- `junban settings <subcommand>` -- list/get/set app settings and inspect active storage
- `junban stats <subcommand>` -- show today's stats and date-range stats
- `junban export` -- export tasks/projects/tags as JSON, CSV, or Markdown
- `junban import [path]` -- preview or apply imports from Junban JSON, Todoist JSON, or Markdown
- `junban tools` -- list registered AI/agent tools
- `junban tool <name>` -- execute a registered AI/agent tool with JSON arguments
- `junban tool inspect <name>` -- inspect a registered tool definition and input schema

**Global runtime options:**

- `--profile <daily|dev>` -- set `JUNBAN_PROFILE`
- `--db-path <path>` -- set `DB_PATH`
- `--storage-mode <sqlite|markdown>` -- set `STORAGE_MODE`
- `--markdown-path <path>` -- set `MARKDOWN_PATH`
- `--log-level <debug|info|warn|error>` -- set `LOG_LEVEL` and the CLI logger threshold

These options can be placed before or after the subcommand. `--json` intentionally remains command-local.

---

### `commands/add.ts`

**Path:** `src/cli/commands/add.ts`
**Purpose:** Handles the `add` command. Parses the natural language description through `parseTask()`, resolves the project (getOrCreate), creates the task, and prints a confirmation. It passes parser-supported task fields through to `TaskService.create()` including due date/time, priority, tags, project, recurrence, estimate, deadline, someday, and dread level.

**Key Exports:** `addTask(description: string, services: AppServices, options?: AddOptions)`

**Key Dependencies:** `parseTask` from `src/parser/task-parser.ts`, `AppServices` from `src/bootstrap.ts`

**Usage:**

```bash
pnpm cli add "buy milk tomorrow p1 #groceries"
# Output: Created: abc12345 [pending] P1 buy milk due 2/21/2026 #groceries

pnpm cli add "deploy to production weekly ~1h !!friday /someday" --json
# Output: { "id": "...", "title": "deploy to production", ... }
```

**Options:**

- `--json` -- output the created task as JSON

---

### `commands/list.ts`

**Path:** `src/cli/commands/list.ts`
**Purpose:** Handles the `list` command. Builds a `TaskFilter` from CLI options and displays matching tasks. It defaults to pending tasks unless a status/all filter is supplied.

**Key Exports:** `listTasks(options: ListOptions, services: AppServices)`

**Key Dependencies:** `TaskFilter`, `Task` types, `AppServices`

**Usage:**

```bash
pnpm cli list
# Lists all pending tasks

pnpm cli list --today
# Lists tasks due today

pnpm cli list --project work
# Lists tasks in the "work" project

pnpm cli list --tag urgent
# Lists tasks tagged "urgent"

pnpm cli list --search "deploy"
# Searches tasks by title/description

pnpm cli list --completed
# Lists completed tasks

pnpm cli list --all --priority 1 --limit 10
# Lists up to ten P1 tasks across statuses

pnpm cli list --due-after today --due-before "next friday"
# Lists pending tasks due in the range

pnpm cli list --json
# Output as JSON array
```

**Options:**

- `--today` -- filter to tasks due today
- `--project <name>` -- filter by project name
- `--tag <name>` -- filter by tag name
- `--search <query>` -- full-text search in title/description
- `--status <pending|completed|cancelled|all>` -- choose status filter
- `--all` -- include all statuses
- `--completed` -- show completed tasks
- `--cancelled` -- show cancelled tasks
- `--priority <p>` -- filter by priority (1-4)
- `--due-after <date>` -- filter tasks due on or after a parsed date
- `--due-before <date>` -- filter tasks due on or before a parsed date
- `--limit <n>` -- limit output count
- `--json` -- output as JSON

---

### `commands/show.ts`

**Path:** `src/cli/commands/show.ts`
**Purpose:** Handles the `show` command and `get` alias. Fetches one task by ID and prints detail rows for status, dates, project, tags, recurrence, estimate, someday, dread, description, and timestamps.

**Key Exports:** `showTask(id: string, services: AppServices, options?: ShowOptions)`

**Usage:**

```bash
pnpm cli show abc12345
pnpm cli get abc12345 --json
```

**Options:**

- `--json` -- output the task as JSON

---

### `commands/done.ts`

**Path:** `src/cli/commands/done.ts`
**Purpose:** Handles the `done` command. Marks a task as completed by ID. Handles `NotFoundError` gracefully.

**Key Exports:** `doneTask(id: string, services: AppServices, options?: DoneOptions)`

**Key Dependencies:** `AppServices`, `NotFoundError`

**Usage:**

```bash
pnpm cli done abc12345
# Output: Completed: buy milk [abc12345]

pnpm cli done abc12345 --json
# Output: { "id": "...", "status": "completed", ... }
```

**Options:**

- `--json` -- output the completed task as JSON

The same module also exports lifecycle helpers used by:

- `reopen <id>` -- calls `TaskService.uncomplete()` and outputs the reopened task
- `cancel <id>` -- updates status to `cancelled`

---

### `commands/edit.ts`

**Path:** `src/cli/commands/edit.ts`
**Purpose:** Handles the `edit` command. Updates task fields by ID. Due dates are parsed through the NLP module. Requires at least one update option.

**Key Exports:** `editTask(id: string, options: EditOptions, services: AppServices)`

**Key Dependencies:** `UpdateTaskInput`, `NotFoundError`, `parseDate` from `src/parser/nlp.ts`

**Usage:**

```bash
pnpm cli edit abc12345 --title "buy organic milk"
# Output: Updated: buy organic milk [abc12345]

pnpm cli edit abc12345 --priority 2
# Sets priority to P2

pnpm cli edit abc12345 --due "next friday"
# NLP-parsed due date

pnpm cli edit abc12345 --description "From the farmer's market"

pnpm cli edit abc12345 --project errands --tags "shopping,urgent"

pnpm cli edit abc12345 --deadline friday --estimate 45m --recurrence weekly --someday

pnpm cli edit abc12345 --clear-due --clear-project --clear-tags --no-someday
```

**Options:**

- `--title <title>` -- new title
- `--priority <p>` -- new priority (1-4)
- `--due <date>` -- new due date (natural language supported)
- `--clear-due` -- clear due date/time
- `--description <desc>` -- new description
- `--project <name>` -- set project, creating it if needed
- `--clear-project` -- clear project and section linkage
- `--tags <tags>` -- replace tags from a comma- or space-separated list
- `--clear-tags` -- remove all tags
- `--deadline <date>` -- set hard deadline (natural language supported)
- `--clear-deadline` -- clear hard deadline
- `--estimate <duration>` -- set estimate in minutes or duration form (`30`, `30m`, `1h`, `1h30m`)
- `--clear-estimate` -- clear estimate
- `--recurrence <rule>` -- set recurrence (`daily`, `weekly`, `monthly`, `yearly`, `weekdays`, `every N days`, `every N weeks`)
- `--clear-recurrence` -- clear recurrence
- `--someday` / `--no-someday` -- set or clear the someday flag
- `--json` -- output as JSON

---

### `commands/delete.ts`

**Path:** `src/cli/commands/delete.ts`
**Purpose:** Handles the `delete` command. Permanently removes a task by ID.

**Key Exports:** `deleteTask(id: string, services: AppServices, options?: DeleteOptions)`

**Key Dependencies:** `AppServices`

**Usage:**

```bash
pnpm cli delete abc12345
# Output: Deleted: buy milk [abc12345]

pnpm cli delete abc12345 --json
# Output: { "deleted": true, "id": "...", "title": "buy milk" }
```

**Options:**

- `--json` -- output as JSON

---

### `commands/projects.ts`

**Path:** `src/cli/commands/projects.ts`
**Purpose:** Handles first-class project resource commands using `ProjectService`.

**Key Exports:**

- `listProjects(services, options)`
- `createProject(name, services, options)`
- `editProject(idOrName, services, options)`
- `archiveProject(idOrName, services, options)`
- `deleteProject(idOrName, services, options)`

**Usage:**

```bash
pnpm cli projects list
pnpm cli projects list --all --json
pnpm cli projects create work --color '#3b82f6' --favorite --view board
pnpm cli projects edit work --name "Deep Work" --parent personal --no-favorite --view list
pnpm cli projects archive work --json
pnpm cli projects delete work
```

**Options:**

- `projects list --all` -- include archived projects; otherwise archived projects are hidden
- `projects create --color <color>` -- set project color
- `projects create --parent <id-or-name>` -- set a parent project resolved by ID or exact name
- `projects create --favorite` -- mark the project as favorite
- `projects create --view <list|board|calendar>` -- set default view
- `projects edit --name <name>` -- rename the project
- `projects edit --color <color>` / `--icon <icon>` -- update display metadata
- `projects edit --parent <id-or-name>` / `--clear-parent` -- set or clear parent linkage
- `projects edit --favorite` / `--no-favorite` -- set or clear favorite state
- `projects edit --view <list|board|calendar>` -- update default view
- `--json` -- output JSON on each project command

Project commands resolve the target by exact ID first, then exact name. Archive/delete call `ProjectService.archive()` and `ProjectService.delete()` and surface `Project not found` if the service reports no write.

---

### `commands/tags.ts`

**Path:** `src/cli/commands/tags.ts`
**Purpose:** Handles tag listing, creation, and deletion using `TagService`.

**Key Exports:** `listTags(services, options)`, `createTag(name, services, options)`, `deleteTag(idOrName, services, options)`

**Usage:**

```bash
pnpm cli tags list
pnpm cli tags create urgent --color '#ef4444'
pnpm cli tags delete urgent --json
```

**Options:**

- `tags create --color <color>` -- set tag color
- `--json` -- output JSON on each tag command

Delete resolves by exact ID or name. Because `TagService` exposes only `getByName()` and `list()`, ID resolution uses the listed tag set before falling back to name lookup.

---

### `commands/templates.ts`

**Path:** `src/cli/commands/templates.ts`
**Purpose:** Handles task template lifecycle commands using `TemplateService` and maps project names to project IDs through `ProjectService`.

**Key Exports:**

- `listTemplates(services, options)`
- `createTemplate(name, services, options)`
- `editTemplate(id, services, options)`
- `deleteTemplate(id, services, options)`
- `runTemplate(id, services, options)`

**Usage:**

```bash
pnpm cli templates list
pnpm cli templates create weekly-review --title "Review week {{week}}" --tags review --priority 2
pnpm cli templates edit tpl_123 --title "Plan week {{week}}" --clear-project
pnpm cli templates run tpl_123 --var week=19
pnpm cli templates instantiate tpl_123 --var week=19 --json
pnpm cli templates delete tpl_123
```

**Options:**

- `templates create --title <title>` -- required task title pattern
- `--description <description>` -- task description pattern
- `--priority <p>` -- priority (1-4)
- `--tags <tags>` -- comma- or space-separated tag list
- `--project <name>` -- existing project name to attach created tasks to
- `--recurrence <rule>` -- recurrence rule validated with shared CLI recurrence parsing
- `templates edit --clear-project` -- clear the template project
- `templates edit --clear-recurrence` -- clear recurrence
- `templates run --var <key=value>` -- repeated variable substitutions for `{{key}}`
- `--json` -- output JSON on each template command

`templates run` has an `instantiate` alias and calls `TemplateService.instantiate()` after validating every `--var` value uses `key=value` format.

---

### `commands/settings.ts`

**Path:** `src/cli/commands/settings.ts`
**Purpose:** Provides a thin CLI wrapper over `services.storage` plus shared settings policy helpers. It intentionally does not introduce an app-wide settings service.

**Key Exports:** `listSettings(services, options)`, `getSetting(key, services, options)`, `setSetting(key, value, services, options)`, `showStorageSettings(options)`

**Usage:**

```bash
pnpm cli settings list
pnpm cli settings get font_size --json
pnpm cli settings set font_size 16
pnpm cli settings storage --json
```

**Options:**

- `--json` -- output JSON on settings commands

`settings list` uses `listSettingsForClient()` to omit sensitive keys. `settings get` uses `readSettingForClient()` so sensitive values are redacted. `settings set` rejects keys not allowed by `isWritableSettingKey()` and prints only a concise confirmation. `settings storage` uses `loadEnv()` after Commander applies global runtime options and reports `{ mode, path }` without bootstrapping services.

---

### `commands/stats.ts`

**Path:** `src/cli/commands/stats.ts`
**Purpose:** Prints productivity stats from `StatsService`.

**Key Exports:** `showTodayStats(services, options)`, `showRangeStats(services, options)`

**Usage:**

```bash
pnpm cli stats today
pnpm cli stats today --json
pnpm cli stats range --from 2026-01-01 --to 2026-01-31
```

**Options:**

- `stats today --json` -- include today's stat row and `currentStreak`
- `stats range --from <YYYY-MM-DD> --to <YYYY-MM-DD>` -- inclusive date range
- `stats range --json` -- output `{ from, to, bestStreak, stats }`

`stats range` validates both dates before calling `StatsService.getStats()` and `StatsService.getBestStreak()`.

---

### `commands/data.ts`

**Path:** `src/cli/commands/data.ts`
**Purpose:** Handles import/export automation commands while reusing the core import/export modules. `export` gathers tasks, projects, and tags from shared services before calling `exportJSON()`, `exportCSV()`, or `exportMarkdown()`. `import` reads a file, calls `parseImport()`, previews by default, and only writes when `--apply` is present.

**Key Exports:**

- `exportData(services, options)`
- `importData(pathArg, services, options)`
- `createImportExecutionServices(services)`

**Usage:**

```bash
pnpm cli export --format json > junban-export.json
pnpm cli export --format csv --output ./tasks.csv

pnpm cli import ./junban-export.json
pnpm cli import --file ./tasks.md --format markdown --json
pnpm cli import ./tasks.md --format markdown --apply
```

**Options:**

- `export --format <json|csv|markdown>` -- choose output format; defaults to `json`
- `export --output <path>` -- write export content to a file and print concise status instead of writing raw content to stdout
- `import [path]` / `import --file <path>` -- choose the source file; passing both is rejected
- `import --format <auto|junban-json|todoist-json|markdown>` -- choose parser format; `auto` passes `undefined` to `parseImport()` so core detection decides
- `import --apply` -- perform writes; without this flag the command is preview-only
- `import --json` -- output structured preview/apply details for automation

Import apply mode adapts `AppServices` to `ImportExecutionServices` by mapping task create/complete/delete, project getByName/create/delete, and `services.storage.transaction` when the active backend advertises transactional rollback support. Imported task tag names flow through `TaskService.create()` and may auto-create tags; transactional backends roll those tag writes back with the import, while non-transactional rollback explicitly removes created tasks/projects but may leave auto-created tags.

---

### `commands/tools.ts`

**Path:** `src/cli/commands/tools.ts`
**Purpose:** Handles the agent-oriented CLI surface. `tools` lists every registered `ToolRegistry` definition. `tool inspect <name>` prints a registered tool's name, description, and input schema/parameters. `tool <name>` validates JSON arguments against that tool's JSON Schema and executes the tool with a shared `ToolContext`.

**Key Exports:**

- `listTools(services, options)`
- `inspectTool(name, services, options)`
- `runTool(name, services, options)`

**Key Dependencies:** `ToolRegistry`, `jsonSchemaToZod`, `createToolContext`, `AppServices`

**Usage:**

```bash
pnpm cli tools --json
pnpm cli tool inspect create_task --json
pnpm cli tool create_task --args '{"title":"Review roadmap","priority":2}'
pnpm cli tool create_task --args '{"title":"Review roadmap","priority":2}' --json
pnpm cli tool create_task --args-file ./tool-args.json
printf '%s' '{"title":"Follow up"}' | pnpm cli tool create_task --args-file -
printf '%s' '{"title":"Follow up"}' | pnpm cli tool create_task --stdin --json
```

**Options:**

- `tools --json` -- output the tool definitions as JSON
- `tool inspect --json` -- output one tool definition as JSON
- `tool --args <json>` -- pass a JSON object directly
- `tool --args-file <path>` -- read a JSON object from a file, or `-` for stdin
- `tool --stdin` -- read a JSON object from stdin; equivalent to `--args-file -`
- `tool --json` -- wrap the tool response in `{ "success": true, "result": ... }`

Design notes:

- The CLI intentionally mirrors the same registered tool registry that MCP exposes, so agents without MCP support still get broad task/project/tag/planning/analytics control from the terminal.
- Arguments are validated before execution to avoid accidental malformed writes.
- Exactly one argument source is allowed for execution: `--args`, `--args-file`, or `--stdin`.
- Tool inspection is limited to definition metadata already present in the registry and does not invent return/result semantics.
- `inspect` is a reserved `tool` subcommand name; a plugin tool named exactly `inspect` is not reachable through the flat `junban tool <name>` command surface.

---

### `formatter.ts`

**Path:** `src/cli/formatter.ts`
**Purpose:** Terminal output formatting for parsed and persisted tasks. It formats add/list rows and multi-line task details consistently without leading indentation.

**Key Exports:** `formatTaskSummary(task: ParsedTask): string`, `formatTaskRow(task, context)`, `formatTaskDetail(task, context)`

**Key Dependencies:** `ParsedTask` from `src/parser/task-parser.ts`, `Task` from `src/core/types.ts`

**Used By:** `add`, `list`, and `show` command handlers.

---

### `options.ts`

**Path:** `src/cli/options.ts`
**Purpose:** Shared strict parsers for CLI option values such as priority, positive integers, project views, ISO date keys, natural-language dates, tag lists, estimates, recurrence rules, and due-range day boundaries.

**Used By:** `list`, `edit`, project, template, and stats command handlers.

---

### `runtime-options.ts`

**Path:** `src/cli/runtime-options.ts`
**Purpose:** Applies global runtime options to environment variables before service bootstrap. This keeps storage/profile selection lazy and avoids database initialization during help/version handling.

**Used By:** `index.ts` `preAction` hook.

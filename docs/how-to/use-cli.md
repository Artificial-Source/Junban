# Use the Junban CLI

This guide is for people who want fast, repeatable task operations from the terminal.

## Install or run

The CLI and MCP server are separate entrypoints. This guide covers the user terminal command, `junban`.

Install the latest GitHub release CLI package with:

```bash
pnpm dlx https://github.com/Artificial-Source/Junban/releases/latest/download/junban-cli.tgz
junban --help
```

This uses `pnpm dlx` to run the release package by URL, and it does not require an npm account or a package published to the npm registry. It installs the `junban-cli.tgz` asset from GitHub Releases.

On Linux, you can also install the desktop app and CLI tools together with the release helper:

```bash
curl -fsSL https://raw.githubusercontent.com/Artificial-Source/Junban/main/scripts/install-linux.sh | sh -s -- --with-cli
```

The helper asks about CLI tools when an interactive terminal is available. Non-interactive runs skip that prompt unless you pass `--with-cli` or set `JUNBAN_INSTALL_CLI=1`.

If the package is later published to the npm registry, the shorter registry install will also work:

```bash
pnpm dlx asf-junban
```

After installing the CLI package, use:

```bash
junban <command>
```

From a source checkout, use:

```bash
pnpm cli <command>
```

The executable comes from `src/cli/index.ts` and uses Commander.js command parsing. The packaged binary name is `junban`; the source workflow keeps `pnpm cli` for contributor convenience.

Desktop packages do not add `junban` to your shell `PATH` by themselves; the Linux helper installs it only when you choose the CLI tools option. If you want the standalone CLI to read the same SQLite database as a packaged desktop app, open `Settings -> Data -> Storage` in the app, copy the database path, and pass it as `DB_PATH` or `--db-path`:

```bash
DB_PATH="/path/from/settings/junban.db" junban list
junban --db-path "/path/from/settings/junban.db" list
```

Global runtime options are applied before the CLI bootstraps storage and services, and can be written before or after the subcommand:

```bash
junban --profile dev list
junban list --profile dev
junban --storage-mode markdown --markdown-path ./tasks list
junban --log-level warn list
```

Available runtime options are `--profile daily|dev`, `--db-path <path>`, `--storage-mode sqlite|markdown`, `--markdown-path <path>`, and `--log-level debug|info|warn|error`. `--json` remains a per-command option, not a global option.

## Add a task

```bash
junban add "buy milk tomorrow p1 #groceries +shopping"
pnpm cli add "buy milk tomorrow p1 #groceries +shopping"
junban add "water plants tomorrow weekly ~30m !!friday /someday #home"
```

CLI add uses natural-language parsing and auto-creates a project when `+project-name` is present. Supported parsed fields include due date/time, priority, tags, project, recurrence, estimate/duration, deadline, someday, and dread level.

## List tasks

```bash
junban list
junban list --today
pnpm cli list
pnpm cli list --today
pnpm cli list --project work
pnpm cli list --tag urgent
pnpm cli list --search "review PR"
pnpm cli list --completed
pnpm cli list --cancelled
pnpm cli list --all --priority 1 --limit 10
pnpm cli list --due-after today --due-before "next friday"
```

`list` defaults to pending tasks. Use `--status pending|completed|cancelled|all`, or convenience flags `--all`, `--completed`, and `--cancelled`, to change the status filter. You can also add `--json` to get machine-readable output.

## Show task details

```bash
junban show <task-id>
junban get <task-id> --json
```

`get` is an alias for `show`.

## Complete, update, and delete by ID

```bash
junban done <task-id>
pnpm cli done <task-id>
pnpm cli done <task-id> --json
pnpm cli reopen <task-id>
pnpm cli cancel <task-id>

pnpm cli edit <task-id> --title "buy almond milk"
pnpm cli edit <task-id> --priority 1
pnpm cli edit <task-id> --due "next friday"
pnpm cli edit <task-id> --clear-due
pnpm cli edit <task-id> --description "bring change"
pnpm cli edit <task-id> --project errands
pnpm cli edit <task-id> --clear-project
pnpm cli edit <task-id> --tags "groceries,urgent"
pnpm cli edit <task-id> --clear-tags
pnpm cli edit <task-id> --deadline "friday"
pnpm cli edit <task-id> --estimate 45m
pnpm cli edit <task-id> --recurrence weekly --someday
pnpm cli edit <task-id> --no-someday

pnpm cli delete <task-id>
```

`edit` requires at least one field. It validates conflicts such as `--due` with `--clear-due`, and keeps all operations non-interactive.

## Manage projects

```bash
junban projects list
junban projects list --all --json
pnpm cli projects create work --color '#3b82f6' --favorite --view board
pnpm cli projects edit work --name "Deep Work" --clear-parent --no-favorite --view list
pnpm cli projects archive work --json
pnpm cli projects delete work
```

Project commands resolve projects by exact ID first, then by exact name. `projects list` hides archived projects by default; add `--all` to include them. Human rows show ID, name, archived state, favorite state, and default view.

## Manage tags

```bash
junban tags list
pnpm cli tags create urgent --color '#ef4444'
pnpm cli tags delete urgent --json
```

Tag deletion resolves by exact ID or name. Tag names are normalized by the core tag service.

## Manage task templates

```bash
junban templates list
pnpm cli templates create weekly-review --title "Review week {{week}}" --tags review --priority 2
pnpm cli templates edit <template-id> --title "Plan week {{week}}" --clear-recurrence
pnpm cli templates run <template-id> --var week=19
pnpm cli templates instantiate <template-id> --var week=19 --json
pnpm cli templates delete <template-id>
```

`templates create` requires `--title`. Template create/edit support `--description`, `--priority`, `--tags`, `--project <name>`, and `--recurrence`; edit also supports `--clear-project` and `--clear-recurrence`. `templates run` and its `instantiate` alias accept repeated `--var key=value` values for `{{key}}` substitution before creating a task.

## Manage settings and storage

```bash
junban settings list
pnpm cli settings get font_size --json
pnpm cli settings set font_size 16
pnpm cli settings storage --json
```

Settings commands use the same storage-backed app settings as the UI. `settings list` omits sensitive keys, and `settings get` redacts sensitive values. `settings set` only writes keys allowed by the shared settings policy and returns a concise confirmation rather than printing the stored value. `settings storage` reports the active storage mode and path after global runtime options are applied.

## Show productivity stats

```bash
junban stats today
pnpm cli stats today --json
pnpm cli stats range --from 2026-01-01 --to 2026-01-31
```

`stats today` includes the current streak. `stats range` requires `--from` and `--to` in `YYYY-MM-DD` format and includes the best streak for that date range.

## Export and import data

Export writes raw export content to stdout by default, which keeps shell redirection and pipelines simple:

```bash
junban export --format json > junban-export.json
pnpm cli export --format markdown
pnpm cli export --format csv --output ./tasks.csv
```

Supported export formats are `json`, `csv`, and `markdown`; JSON includes tasks, projects, tags, export time, and version. CSV and Markdown export task-oriented views.

Import is preview-only unless you pass `--apply`:

```bash
junban import ./junban-export.json
pnpm cli import --file ./tasks.md --format markdown
pnpm cli --profile dev import ./tasks.md --format markdown --json
pnpm cli import ./tasks.md --format markdown --apply
```

Use `--format auto|junban-json|todoist-json|markdown` to control parsing; `auto` is the default. Do not pass both a positional path and `--file`. Preview output reports task/project/tag counts, warnings, and the parsed format without writing anything. `--json` returns the same preview/apply information in a structured object for automation. In apply mode, projects are created or reused through the core project service and tasks are imported through the shared rollback-aware import executor. Tag names passed to task creation may auto-create tags; transactional backends roll those back with the import, while non-transactional rollback explicitly removes created tasks/projects but may leave auto-created tags.

## Common notes

- `--json` output is available on core task flows and the resource groups documented above.
- `list` defaults to pending tasks.
- If an ID does not exist, commands fail with `Task not found` output.
- The CLI bootstrap path shares the same service layer as the web app (`bootstrap()`), so it works against the same profile/database configured for the process.

## Agent tool mode

For agents that have terminal control but do not support MCP, the CLI can expose the same registered AI tool surface used by the app and MCP server.

List available tools:

```bash
junban tools
junban tools --json
pnpm cli tools --json
```

Inspect a tool definition before calling it:

```bash
junban tool inspect create_task
pnpm cli tool inspect create_task --json
```

Inspection prints the registered name, description, and input schema/parameters. It does not promise result semantics beyond what the tool definition exposes. `inspect` is a reserved `tool` subcommand name, so a plugin tool with that exact name is not callable through `junban tool inspect`.

Run a tool with JSON arguments:

```bash
junban tool create_task --args '{"title":"Review roadmap","priority":2}'
pnpm cli tool query_tasks --args '{"status":"pending"}'
```

Add `--json` when you want a stable response envelope around the tool result, including plugin tools that may return plain text:

```bash
junban tool create_task --args '{"title":"Review roadmap","priority":2}' --json
```

For larger payloads, pass a file or stdin:

```bash
junban tool extract_tasks_from_text --args-file ./capture.json
printf '%s' '{"title":"Follow up with Sam"}' | junban tool create_task --args-file -
printf '%s' '{"title":"Follow up with Sam"}' | junban tool create_task --stdin --json
```

Tool arguments are validated against each registered tool schema before execution. Use only one argument source per call: `--args`, `--args-file`, or `--stdin`. Built-in tools return JSON strings directly; `--json` wraps any tool output in `{ "success": true, "result": ... }` for agents that need a stable parse contract.

## Related docs

- Full CLI reference: [`../reference/backend/CLI.md`](../reference/backend/CLI.md)
- Development setup and profile behavior: [`../guides/SETUP.md`](../guides/SETUP.md)
- Command registration entrypoint: [`../../src/cli/index.ts`](../../src/cli/index.ts)

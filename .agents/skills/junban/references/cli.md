# Junban CLI reference (agent-oriented)

The installed binary is `junban`. From a source checkout you can also run
`pnpm cli -- <args>` (dev profile) or `tsx src/cli/index.ts` / the built
`dist-node/cli/index.js` entry with your own env.

Canonical maintainer docs: [docs/backend/CLI.md](https://github.com/Artificial-Source/Junban/blob/developer/docs/backend/CLI.md).

## Surfaces

| Surface                 | Purpose                                                                    | Plugin load                                                       |
| ----------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Human task commands     | `add`, `list`, `done`, `edit`, `delete`                                    | No                                                                |
| Storage / recovery      | `storage status` / `storage migrate`; `recovery list` / `recovery restore` | No (no active bootstrap for migrate/recovery paths as documented) |
| Catalog                 | `junban tools [--json]`                                                    | Yes (`plugin-catalog`)                                            |
| Exact call              | `junban tool call <raw_name> [--input-json <object>] [--json]`             | Yes                                                               |
| Direct built-in aliases | e.g. `create-task`, `update-task`, `complete-task`, `set-reminder`         | No (`direct-builtin`)                                             |

`--json` on registry surfaces is accepted as a compatibility no-op; output is
always JSON for those commands.

## Catalog contract

```bash
junban tools --json
```

Stdout is exactly one JSON document:

```json
{
  "format": "junban-tool-catalog",
  "version": 1,
  "tools": [
    {
      "name": "create_task",
      "source": "builtin",
      "origin": "builtin",
      "command": "create-task",
      "commandUnavailableReason": null,
      "description": "...",
      "inputSchema": { "type": "object", "properties": {}, "required": [] }
    }
  ]
}
```

- Tools are sorted by raw `name` with a locale-independent Unicode lexicographic comparator.
- `origin` is the trusted provenance classifier (`builtin` or `plugin`). Filter
  plugins with `origin == "plugin"`; `source` remains the raw plugin ID and may
  itself be `builtin` for a compatible community plugin ID.
- `command` is the kebab direct alias, or `null` when unavailable.
- `commandUnavailableReason` is one of: `dynamic-plugin-tool`,
  `reserved-command`, `ambiguous-alias`, `invalid-alias`, or `null`.
- Do not freeze a tool count in prompts; re-read the catalog after plugin
  changes.

Inspect one tool's schema:

```bash
junban tools --json | jq '.tools[] | select(.name=="set_reminder")'
```

## Input grammar

### Direct commands (built-ins with a catalog `command`)

- Top-level schema properties become kebab-case flags when the alias is legal
  and unambiguous: `taskId` → `--task-id`, `remindAt` → `--remind-at`.
- Scalars: strings as-is; numbers as decimal literals; booleans exactly
  `true` or `false`; enums must match schema values.
- Arrays, objects, unions, and null-capable values are JSON-decoded when
  exposed as flags, or supplied via `--input-json`.
- `--input-json '<object>'` uses **exact raw property names** (`taskId`, not
  `task-id`).
- Do not supply the same property both as a flag and inside `--input-json`.
- Do not repeat `--input-json` or `--json`.
- Values beginning with `-` may use `--option=-value` or `--input-json`.
- Required fields may be satisfied entirely by `--input-json`.

### Exact call (all tools, including plugins)

```bash
junban tool call <raw_name> --input-json '{"prop":"value"}'
```

Omitted `--input-json` defaults to `{}` (valid for no-argument tools). Exact
raw name is always authoritative even when a direct alias exists.

### Reserved names

Direct command aliases never collide with: `add`, `list`, `done`, `edit`,
`delete`, `storage`, `recovery`, `tools`, `tool`, `help`.

Option aliases never use: `help`, `version`, `json`, `input-json`.

## Output and stderr

- Registry commands write **exactly one** JSON value/document to stdout, then
  exit.
- `console.log` / `debug` / `info` / `warn` from bootstrap and plugins are
  redirected to **stderr** on registry surfaces so agents can `JSON.parse`
  stdout safely.
- Transport failures exit nonzero with:

  ```json
  { "error": "human readable message", "code": "TOOL_NOT_FOUND" }
  ```

  Common codes: `TOOL_NOT_FOUND`, `VALIDATION_ERROR`, `TOOL_OUTPUT_INVALID`,
  `CLI_ERROR`.

- A resolved tool string is still transport success (same as MCP). If the
  JSON body contains `"error": "..."`, treat that as a domain failure and
  fix inputs rather than retrying blindly.
- Cleanup/unload failure prevents emitting a buffered success and returns
  nonzero `CLI_ERROR`.

## Executable examples

Use a **private** disposable database. Junban rejects world/group-writable SQLite
parents, so a permissive umask (for example `0002`) will fail closed on a
`0775` directory. Do not rely on an arbitrary public `/tmp` path remaining
private:

```bash
umask 077
DEMO_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/junban-agent-demo.XXXXXX")"
chmod 700 "$DEMO_ROOT"
export STORAGE_MODE=sqlite
export DB_PATH="$DEMO_ROOT/junban.db"
export PLUGIN_DIR="$DEMO_ROOT/plugins"
mkdir -p "$PLUGIN_DIR"
chmod 700 "$PLUGIN_DIR"
```

Parse pattern (diagnostics on a private stderr file under the demo root):

```bash
result="$(junban create-task --title "Demo" --json 2>"$DEMO_ROOT/stderr.log")"
printf '%s\n' "$result" | jq .
```

### Create, query, complete

```bash
junban create-task --title "Write release notes" --priority 2 --json
# → { "success": true, "task": { "id": "...", "title": "Write release notes", ... } }

TASK_ID="$(junban query-tasks --status pending --search "Write release notes" --json \
  | jq -er '.tasks[0].id')"

junban complete-task --task-id "$TASK_ID"
```

### Projects and tags

```bash
junban create-project --name "Agent Project" --json
# capture project id from JSON

junban create-task --input-json '{"title":"Plan work","projectId":"<project-id>","tags":["focus"]}'

junban list-tags --json
junban add-tags-to-task --input-json '{"taskId":"<task-id>","tags":["deep-work"]}'
junban query-tasks --tag focus --status pending --json
```

### Reminders

```bash
junban set-reminder --input-json \
  '{"taskId":"<task-id>","remindAt":"2099-01-01T12:00:00.000Z"}'

# equivalent direct flags when exposed by the schema:
junban set-reminder --task-id '<task-id>' --remind-at '2099-01-01T12:00:00.000Z'

junban list-reminders --filter upcoming --json
junban snooze-reminder --task-id '<task-id>' --minutes 30
junban dismiss-reminder --task-id '<task-id>'
```

`remindAt` is an ISO-8601 **instant**. Floating due dates remain `YYYY-MM-DD`
where the tool schema uses date-only fields. CLI "today" filters use the
**process-local** calendar day.

### Exact fallback and structured input

```bash
junban tool call create_task --input-json '{"title":"Exact call only path"}'

junban tool call bulk_create_tasks --input-json '{
  "tasks": [
    { "title": "One" },
    { "title": "Two", "priority": 1 }
  ]
}'

junban update-task --input-json '{"taskId":"<id>","title":"Renamed","priority":3}'
```

### Plugin tools (exact-call only)

After plugins activate and permissions allow `ai:tools`, catalog entries from
plugins show `"command": null` and
`"commandUnavailableReason": "dynamic-plugin-tool"`.

CLI packaging bundles only first-party built-ins whose manifest declares the
exact permission `ai:tools` (currently **timeblocking**). Community plugins
are not in the tarball; point `PLUGIN_DIR` at an explicit directory when you
need them.

Names are scoped as `<pluginId>__<localToolName>`, for example:

```bash
junban tools --json | jq '.tools[] | select(.origin=="plugin") | {name, source}'

junban tool call timeblocking__timeblocking_list_blocks \
  --input-json '{"date":"2026-07-27"}'
```

There is no stable kebab direct command for plugin tools — always use
`tool call` with the catalog `name`.

## Human commands vs registry tools

`junban add` / `list` / `done` / `edit` / `delete` remain NLP-friendly human
commands. Prefer registry tools (`create-task`, `query-tasks`, …) when you
need full schema parity with MCP and stable JSON field names.

`done` / `edit` / `delete` accept generated URL-safe IDs that may begin with
`-` as the positional `<id>`.

## Lifecycle notes for agents

- Direct built-in commands bootstrap services, run one tool, close storage;
  they do **not** activate plugins.
- `tools` and `tool call` await plugin load, then dispose plugins before
  closing storage on every path (success or failure).
- Help/version paths stay human text and do not bootstrap storage.

## Installed vs source

| Invocation               | Profile / data defaults                                |
| ------------------------ | ------------------------------------------------------ |
| `pnpm cli -- …`          | Repository script forces **dev** profile               |
| Installed `junban`       | **daily** defaults from `loadEnv()` unless you set env |
| Packaged desktop AppData | Separate single-owner server DB — **do not open**      |

Released install sketch (no secrets):

```bash
export JUNBAN_CLI_PREFIX="$HOME/.local/junban-cli"
npm install --global --prefix "$JUNBAN_CLI_PREFIX" ./junban-cli.tgz
export PATH="$JUNBAN_CLI_PREFIX/bin:$PATH"
export STORAGE_MODE=sqlite
export DB_PATH="$HOME/.local/share/junban-cli/junban.db"
junban tools --json
```

## Storage and recovery (operators)

Use dedicated docs before migrate/restore. Brief agent rules:

- `junban storage status [--json]` reports capacity for the active backend.
- `junban storage migrate …` and `junban recovery …` are explicit path
  operations; they are not casual task tools.
- Never delete destination marker/temp files to "force" recovery.

See [CLI.md](https://github.com/Artificial-Source/Junban/blob/developer/docs/backend/CLI.md) for full migrate/recovery
contracts.

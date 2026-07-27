# Junban MCP reference (agent-oriented)

MCP exposes the **same ToolRegistry** as the CLI registry surfaces, plus
read-only resources and workflow prompts. Domain execution is delegated to
`ToolRegistry.execute` — do not expect divergent schemas for the same raw
tool name.

Canonical maintainer docs: [docs/backend/MCP.md](https://github.com/Artificial-Source/Junban/blob/developer/docs/backend/MCP.md).

## Launch truth (source-only today)

There is **no** packaged `junban mcp` binary in `junban-cli.tgz`. Start MCP
from a Junban source checkout with Node 22 + pnpm:

```bash
pnpm --dir /absolute/path/to/junban mcp
```

Equivalent repository root form:

```bash
cd /absolute/path/to/junban && pnpm mcp
```

`pnpm mcp` injects the **dev** profile (same helper as `pnpm cli`). That data
is independent of:

- packaged desktop / hosted AppData SQLite
- an installed CLI's dedicated `DB_PATH`
- other profiles unless you deliberately share env paths

Never point MCP at the packaged desktop database file.

stdio transport: **JSON-RPC only on stdout**. The server redirects ordinary
console log/debug/info/warn output to stderr (same purity goal as CLI registry
commands).

## Client configuration

Claude Desktop / MCP-compatible clients:

```json
{
  "mcpServers": {
    "junban": {
      "command": "pnpm",
      "args": ["--dir", "/absolute/path/to/junban", "mcp"]
    }
  }
}
```

Custom stdio client (TypeScript sketch):

```typescript
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "pnpm",
  args: ["--dir", "/absolute/path/to/junban", "mcp"],
});

const client = new Client({ name: "my-agent", version: "1.0.0" });
await client.connect(transport);

const listed = await client.listTools();
// Discover names/schemas before calling — do not hardcode a tool count.

await client.callTool({
  name: "create_task",
  arguments: { title: "From MCP", priority: 2 },
});

const today = await client.readResource({ uri: "junban://tasks/today" });
```

## Discovery-first workflow

1. Connect and call **`tools/list`**.
2. Match the user intent to a tool **name** and read its **input schema**.
3. For situational awareness, read resources (`junban://tasks/today`,
   `junban://projects`, `junban://tags`, …) before mutating.
4. Call tools with **exact IDs** obtained from prior tool/resource JSON.
5. Re-read or `query_tasks` to verify mutations.
6. On errors, read the MCP error content (`isError: true`) and adjust; do not
   invent alternate parameter names.

Parity note: CLI `junban tools` catalogs the same loaded registry for a given
profile/plugin activation set. Naming differs only in transport:

| Concern       | CLI                                       | MCP                            |
| ------------- | ----------------------------------------- | ------------------------------ |
| List tools    | `junban tools` → `junban-tool-catalog` v1 | `tools/list`                   |
| Invoke        | direct kebab and/or `tool call <raw>`     | `tools/call` with raw `name`   |
| Extra surface | storage/recovery human commands           | resources + prompts            |
| Plugin tools  | exact `tool call` only                    | ordinary tool names after load |

## Time semantics (critical)

MCP static **today / overdue / today stats** resources and default planning
prompt dates use the **UTC** calendar day. MCP cannot infer a remote browser
or desktop timezone.

| Value                               | Rule                                                       |
| ----------------------------------- | ---------------------------------------------------------- |
| `YYYY-MM-DD`                        | Floating calendar date                                     |
| ISO timestamp                       | Instant; day classification for MCP today filters uses UTC |
| CLI `--today` / process-local tools | Process-local calendar (may differ from MCP UTC "today")   |

When coordinating CLI and MCP against one shared dev database, compare
date-only fields carefully around local midnight vs UTC midnight.

## Representative tool groups

Use `tools/list` as authority. Groups that agents commonly need:

- Tasks: `create_task`, `update_task`, `complete_task`, `delete_task`,
  `query_tasks`, bulk variants
- Projects: `create_project`, `list_projects`, `get_project`, `update_project`,
  `delete_project`
- Tags: `list_tags`, `add_tags_to_task`, `remove_tags_from_task`
- Reminders: `list_reminders`, `set_reminder`, `snooze_reminder`,
  `dismiss_reminder`
- Planning / analytics: `plan_my_day`, `daily_review`, workload and stats tools

Reminder tools edit task reminder intent through `TaskService`. They are
**not** notification delivery-worker APIs; delivery ownership stays inside
Junban.

Example mutation sequence:

```text
tools/call query_tasks { "status": "pending", "search": "groceries" }
tools/call set_reminder {
  "taskId": "<full-id>",
  "remindAt": "2099-01-01T12:00:00.000Z"
}
tools/call list_reminders { "filter": "upcoming" }
tools/call complete_task { "taskId": "<full-id>" }
```

## Resources

Static (read-only snapshots):

| URI                      | Notes                                                |
| ------------------------ | ---------------------------------------------------- |
| `junban://tasks/pending` | Pending task summaries                               |
| `junban://tasks/today`   | Due on/before current **UTC** day (includes overdue) |
| `junban://tasks/overdue` | Due before current **UTC** day                       |
| `junban://projects`      | Non-archived projects                                |
| `junban://tags`          | All tags                                             |
| `junban://stats/today`   | Stats for current **UTC** day                        |

Dynamic templates:

- `junban://tasks/{taskId}`
- `junban://projects/{projectId}`

## Prompts

| Name            | Role                                                                 |
| --------------- | -------------------------------------------------------------------- |
| `plan-my-day`   | Morning planning; optional `energy_level`                            |
| `daily-review`  | End-of-day review; optional `date` (`YYYY-MM-DD`, default UTC today) |
| `quick-capture` | Natural-language capture argument `task`                             |

## Plugin tools over MCP

MCP startup loads plugins. Tools registered with `ai:tools` appear in
`tools/list` after successful activation and permissions, with scoped names
`<pluginId>__<localName>` (for example timeblocking tools). Call them like
any other tool; there is no separate plugin transport.

First-party CLI packaging of `ai:tools` built-ins does not change MCP source
launch: MCP uses the checkout's plugin loader and approvals.

## Lifecycle

1. Client spawns `pnpm --dir … mcp`; the stdio session lives with that spawned
   process.
2. Server bootstraps AppServices (same graph family as CLI/web).
3. Plugins load; tools/resources/prompts register.
4. Clients should terminate the child process when finished.

The current SIGINT handler exits the process; it does **not** expose an awaited
plugin/runtime/storage cleanup contract and does not promise `onUnload()`.
For one-shot automation, prefer the CLI. For multi-turn assistants that need
resources and continuous tool discovery, prefer MCP.

## Errors

Tool failures return MCP error content with `isError: true` and a text body
(for example not-found or validation). Capacity and storage errors surface as
actionable messages; do not strip codes when relaying to operators.

## Safety recap

- Query before delete/complete-all style operations.
- Use full IDs from tool/resource payloads.
- Keep tokens and filesystem secrets out of MCP transcripts.
- Confirm which profile/database the checkout MCP process opened before
  mutating personal data.

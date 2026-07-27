# MCP Server — Internal Documentation

The MCP (Model Context Protocol) server (`src/mcp/`) exposes Junban's task management capabilities to external AI agents and apps. Any MCP-compatible client — Claude Desktop, personal assistants, other ASF apps, or custom agents — can manage tasks, projects, tags, and get productivity insights over a local stdio connection.

This document describes the MCP surface area and integration model. Exact tool counts should follow the live ToolRegistry / `tools/list` rather than being hardcoded in multiple places. The CLI shares that registry through `junban tools` and `junban tool call` ([CLI.md](CLI.md)); transport, discovery naming, resources/prompts, and calendar semantics still differ. Agent workflow guidance lives in the combined skill [`.agents/skills/junban/SKILL.md`](../../.agents/skills/junban/SKILL.md).

---

## Architecture Overview

```
External MCP Client (Claude Desktop, custom agent, etc.)
    |
    | JSON-RPC over stdio
    v
src/mcp/server.ts  (entry point)
    |
    ├── registerMcpTools()      → ToolRegistry (all registered AI tools)
    ├── registerMcpResources()  → TaskService, ProjectService, TagService, StatsService
    └── registerMcpPrompts()    → pre-built conversation starters
    |
    v
bootstrap() → AppServices (same as CLI and web app)
```

The MCP server reuses the exact same `bootstrap()` and `ToolRegistry` as the CLI and web app — zero business logic duplication.

---

## Running the MCP Server

MCP is **source-checkout launched** today. There is no packaged `junban mcp` command inside `junban-cli.tgz` or the installed `junban` binary.

```bash
pnpm mcp
# or from any working directory:
pnpm --dir /absolute/path/to/junban mcp
```

`pnpm mcp` injects the **dev** profile (same helper as `pnpm cli`). That checkout data does not automatically share packaged desktop AppData or an installed CLI `DB_PATH`. Do not point MCP at the single-owner packaged/served AppData database.

This starts the server on stdio (JSON-RPC only on stdout; ordinary logs go to stderr). For Claude Desktop, add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "junban": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/junban", "mcp"]
    }
  }
}
```

### Registry parity and discovery-first use

MCP tools are registered by iterating `toolRegistry.getDefinitions()` and executing through `toolRegistry.execute()`—the same definitions and executors the CLI catalog exposes for a given profile and plugin activation set. Prefer **`tools/list`** (and CLI `junban tools`) before calling tools; do not freeze names or counts in client prompts. Plugin tools appear only after plugin load and permissions, with scoped names `<pluginId>__<localName>`, and are ordinary MCP tools (CLI still requires exact `tool call` for plugins).

Transport differences that agents must keep straight:

| Topic         | MCP                                                      | CLI registry surfaces                                       |
| ------------- | -------------------------------------------------------- | ----------------------------------------------------------- |
| List          | `tools/list`                                             | `junban tools` → `junban-tool-catalog` v1                   |
| Call          | raw tool `name`                                          | direct kebab alias and/or `junban tool call <raw>`          |
| Extras        | resources + prompts                                      | human task/storage/recovery commands                        |
| Today filters | UTC calendar day for static today/overdue/stats          | process-local calendar for human `--today` / local services |
| Date shapes   | `YYYY-MM-DD` floating dates; ISO timestamps are instants | same shared tool schemas                                    |

For a custom agent using the MCP SDK:

```typescript
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "pnpm",
  args: ["--dir", "/path/to/junban", "mcp"],
});

const client = new Client({ name: "my-agent", version: "1.0.0" });
await client.connect(transport);

// Create a task
await client.callTool({
  name: "create_task",
  arguments: { title: "Buy groceries", priority: 2 },
});

// Read today's tasks
const today = await client.readResource({ uri: "junban://tasks/today" });
```

---

## Files

### `server.ts`

**Path:** `src/mcp/server.ts`
**Purpose:** Entry point. Redirects `console.log`/`console.debug`/`console.warn`/`console.info` to stderr (stdio MCP requirement — only JSON-RPC on stdout). Calls `bootstrap()` to initialize services, creates `McpServer`, registers tools/resources/prompts, connects via `StdioServerTransport`.
**Key Dependencies:** `bootstrap`, `McpServer`, `StdioServerTransport`

### `tools.ts`

**Path:** `src/mcp/tools.ts`
**Purpose:** Registers all `ToolRegistry` tools as MCP tools. Iterates `toolRegistry.getDefinitions()`, converts each tool's JSON Schema parameters to a full Zod object schema via `jsonSchemaToZodObject()`, and delegates execution to `toolRegistry.execute()`.
**Key Exports:**

- `registerMcpTools(server, toolRegistry, toolContext)` — registers all tools on the MCP server
  **Key Dependencies:** `ToolRegistry`, `jsonSchemaToZodObject`, `toMcpError`

### `resources.ts`

**Path:** `src/mcp/resources.ts`
**Purpose:** Registers 6 static resources and 2 dynamic resource templates for read-only data access.
**Key Exports:**

- `registerMcpResources(server, services)` — registers all resources
  **Key Dependencies:** `AppServices`, `McpServer`, `ResourceTemplate`

### `prompts.ts`

**Path:** `src/mcp/prompts.ts`
**Purpose:** Registers 3 pre-built prompts for common productivity workflows.
**Key Exports:**

- `registerMcpPrompts(server)` — registers all prompts
  **Key Dependencies:** `McpServer`, `zod`

### `schema-converter.ts`

**Path:** `src/mcp/schema-converter.ts` (re-export shim) and `src/utils/json-schema-to-zod.ts` (implementation)
**Purpose:** Converts JSON Schema objects (as used by `ToolDefinition.parameters`) to Zod schemas for `McpServer.registerTool()` and tool execution. The shared converter recursively handles nested objects, arrays of objects, arrays of scalars, enums, required/optional fields, descriptions, `additionalProperties`, and common string/number bounds used by Junban tools.
**Key Exports:**

- `jsonSchemaToZod(schema)` — returns `Record<string, z.ZodTypeAny>` for raw-shape callers
- `jsonSchemaToZodObject(schema)` — returns the full object parser, preserving top-level passthrough, strict, and catchall behavior

### `context.ts`

**Path:** `src/mcp/context.ts`
**Purpose:** Factory that extracts a `ToolContext` from `AppServices`.
**Key Exports:**

- `createToolContext(services)` — returns task/project/tag/stats services, read-capable storage, and `aiMemoryService`. Memory tools await that application service, so MCP shares the same validation, transaction, idempotent retry outcome, and post-commit event behavior as Hono, Vite, direct UI, and in-chat tool callers instead of mutating storage from MCP.

### `errors.ts`

**Path:** `src/mcp/errors.ts`
**Purpose:** Maps Junban error classes to MCP error responses with `isError: true`.
**Key Exports:**

- `toMcpError(err)` — returns `{ content: [{ type: "text", text }], isError: true }`

---

## Tools

All tools from `ToolRegistry` are exposed as MCP tools with identical names, descriptions, and parameters. See [AI.md](AI.md) for full tool documentation and re-list via `tools/list` at runtime. MCP reminder tools edit/query task reminder intent through `TaskService`, which now normalizes and reconciles durable occurrences. The global delivery-owner lease and claim/delivered/failed protocol are intentionally not MCP tools: an AI client must not become a notification delivery worker merely by listing or snoozing reminders.

### Lifecycle

1. Client spawns `pnpm --dir … mcp` (stdio); the session lives with that spawned process.
2. Server bootstraps AppServices, loads plugins, registers tools/resources/prompts.
3. Clients should terminate the child process when finished.

The current SIGINT handler exits the process rather than exposing an awaited plugin/runtime/storage cleanup contract. Client transport close or process exit must not be interpreted as a promise that plugin `onUnload()` completed. For one-shot shell automation prefer the CLI; for multi-turn assistants that need resources and continuous discovery prefer MCP.

| Category     | Tools                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task CRUD    | `create_task`, `update_task`, `complete_task`, `delete_task`                                                                                                               |
| Task Query   | `query_tasks`                                                                                                                                                              |
| Project CRUD | `create_project`, `list_projects`, `get_project`, `update_project`, `delete_project`                                                                                       |
| Reminders    | `list_reminders`, `set_reminder`, `snooze_reminder`, `dismiss_reminder` (`snooze_reminder` uses `max(now, remindAt) + minutes`, so overdue reminders move into the future) |
| Tags         | `list_tags`, `add_tags_to_task`, `remove_tags_from_task`                                                                                                                   |
| Organization | `break_down_task`, `check_duplicates`, `suggest_tags`, `find_similar_tasks`                                                                                                |
| Analytics    | `analyze_workload`, `check_overcommitment`, `analyze_completion_patterns`, `get_energy_recommendations`, `get_productivity_stats`                                          |
| Planning     | `plan_my_day`, `daily_review`                                                                                                                                              |

---

## Resources (8 total)

### Static Resources

| URI                      | Description                        | Returns                                                                                           |
| ------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| `junban://tasks/pending` | All pending tasks                  | Array of task summaries (id, title, status, priority, dueDate, projectId, tags, estimatedMinutes) |
| `junban://tasks/today`   | Tasks due today (includes overdue) | Array of task summaries                                                                           |
| `junban://tasks/overdue` | Overdue tasks (due before today)   | Array of task summaries                                                                           |
| `junban://projects`      | All non-archived projects          | Array of project objects                                                                          |
| `junban://tags`          | All tags                           | Array of tag objects (id, name, color)                                                            |
| `junban://stats/today`   | Today's productivity stats         | Stats object + currentStreak                                                                      |

### Dynamic Resource Templates

| URI Template                    | Description            | Returns                       |
| ------------------------------- | ---------------------- | ----------------------------- |
| `junban://tasks/{taskId}`       | Single task detail     | Full task object (all fields) |
| `junban://projects/{projectId}` | Project with its tasks | Project object + tasks array  |

---

## Prompts (3 total)

| Name            | Description                                                                         | Arguments                                          |
| --------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------- |
| `plan-my-day`   | Morning planning — reviews today's tasks, overdue items, suggests prioritized order | `energy_level` (optional): "low", "medium", "high" |
| `daily-review`  | End-of-day review — summarizes accomplishments and pending work                     | `date` (optional): YYYY-MM-DD, defaults to today   |
| `quick-capture` | Fast task creation from natural language                                            | `task` (required): natural language description    |

---

## Error Handling

Tool execution errors are caught and returned as MCP error content:

| Error Class                  | MCP Response                                                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `NotFoundError`              | `{ isError: true, content: [{ type: "text", text: "Task not found: <id>" }] }`                                              |
| `ValidationError`            | `{ isError: true, content: [{ type: "text", text: "Validation error: <message>" }] }`                                       |
| `MarkdownVaultCapacityError` | `{ isError: true, content: [{ type: "text", text: "MARKDOWN_VAULT_CAPACITY_EXCEEDED: <actionable migration guidance>" }] }` |
| `StorageError`               | `{ isError: true, content: [{ type: "text", text: "Storage error: <message>" }] }`                                          |
| Other                        | `{ isError: true, content: [{ type: "text", text: "Error: <message>" }] }`                                                  |

---

## Tests

Protocol tests use `InMemoryTransport` from the MCP SDK to create a linked server/client pair without stdio. A focused source assertion covers entry-point console redirect/restore wiring without launching a persistent stdio process.

| Test File                            | What's Covered                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/mcp/schema-converter.test.ts` | JSON Schema → Zod for scalar fields, nested objects, arrays of objects, enums, required/optional fields, bounds, and `additionalProperties` |
| `tests/mcp/tools.test.ts`            | Tool listing, create/complete/query tasks via MCP, project CRUD, dynamic argument preservation, error handling                              |
| `tests/mcp/resources.test.ts`        | Static resources and dynamic templates, empty/populated data, not-found errors                                                              |
| `tests/mcp/prompts.test.ts`          | Prompt listing, argument handling, defaults, well-formed messages                                                                           |
| `tests/mcp/server-stdio.test.ts`     | Source-level stdio purity assertion for `console.debug` redirect and SIGINT restoration                                                     |

---

## Key Design Decisions

1. **Zero duplication**: Tools are registered by iterating `ToolRegistry.getDefinitions()` and delegating to `ToolRegistry.execute()`. No tool logic is reimplemented.

2. **Same bootstrap**: The MCP server calls the same `bootstrap()` as the CLI, sharing identical service wiring. AI memory tool writes therefore complete through `AiMemoryService` before MCP reports tool success; no credential or secret values are added to tool results or invalidation events.

3. **JSON Schema → Zod bridge**: The existing tools define parameters as JSON Schema objects (for LLM providers). MCP registration uses the full-object converter so top-level `additionalProperties` semantics match direct AI tool execution. `src/utils/json-schema-to-zod.ts` is the shared recursive converter, and `src/mcp/schema-converter.ts` re-exports it for MCP ownership compatibility.

4. **stdio transport**: Standard for local MCP servers. Claude Desktop, the MCP CLI inspector, and custom agents all support stdio.

5. **Console redirection**: MCP stdio requires only JSON-RPC on stdout. Ordinary console log/debug/info/warn output is redirected to stderr so logging doesn't corrupt the protocol stream; `console.error` already writes stderr.

6. **Shared registry, distinct transports**: CLI catalog/direct/exact surfaces and MCP tools share ToolRegistry execution. Agents still choose CLI vs MCP by session shape (see the [junban skill](../../.agents/skills/junban/SKILL.md)), and must honor UTC-today MCP resources versus process-local CLI calendar behavior.

## 9+ remediation notes

- MCP tool input schemas are converted from JSON Schema recursively. Nested objects, arrays of objects, required fields, enums, bounds, nullable types, descriptions, and top-level `additionalProperties` semantics are preserved so bulk and plugin tool contracts are not degraded or silently stripped.

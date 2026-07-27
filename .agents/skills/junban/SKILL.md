---
name: junban
description: >-
  Operate ASF Junban local-first tasks through the shared ToolRegistry via CLI
  or MCP. Use when creating, updating, completing, querying, tagging, or
  reminding about Junban tasks; when choosing between junban CLI one-shots and
  source-checkout MCP sessions; when discovering tools with junban tools or
  tools/list; when handling floating YYYY-MM-DD dates vs ISO timestamps;
  when troubleshooting storage profiles, packaged AppData isolation, hosted
  access, or API tokens without exposing secrets.
---

# Junban agent interfaces

Junban exposes one shared **ToolRegistry** to both the terminal CLI and the
MCP server. Prefer discovery over memorized catalogs, exact IDs over titles,
and verify every mutation from structured output.

Canonical docs: [CLI](https://github.com/Artificial-Source/Junban/blob/developer/docs/backend/CLI.md),
[MCP](https://github.com/Artificial-Source/Junban/blob/developer/docs/backend/MCP.md),
[Setup](https://github.com/Artificial-Source/Junban/blob/developer/docs/guides/SETUP.md),
[Security](https://github.com/Artificial-Source/Junban/blob/developer/docs/guides/SECURITY.md).

Progressive detail:

- CLI surfaces, flags, JSON I/O, packaging → [references/cli.md](references/cli.md)
- MCP launch, resources, prompts, time semantics → [references/mcp.md](references/mcp.md)

## Choose CLI or MCP

| Choose               | When                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| **CLI (`junban`)**   | Local shell, scripts, CI, one-shot deterministic JSON, storage migrate/recovery, quick catalog inspection |
| **MCP (`pnpm mcp`)** | Persistent agent sessions that need live `tools/list`, resources, and prompts                             |

Do **not** invent a packaged `junban mcp` command. MCP is launched from a
source checkout today:

```bash
pnpm --dir /absolute/path/to/junban mcp
```

Installed npm binary is `junban` only (from `junban-cli.tgz` or a local pack).

## Decision workflow

1. **Pick the transport** using the table above.
2. **Discover before use**
   - CLI: `junban tools --json` → format `junban-tool-catalog` version `1`
   - MCP: `tools/list` (and resources/prompts as needed)
3. **Inspect the exact schema** for the tool you will call (`inputSchema` in
   the catalog, or the MCP tool descriptor). Do not guess property names.
4. **Query before mutate** — list/query projects, tags, and tasks; capture
   full IDs from JSON, never truncated display IDs.
5. **Call with exact IDs and typed fields**
   - Built-ins: kebab direct commands when the catalog lists a `command`, or
     always-authoritative `junban tool call <raw_name> --input-json '{...}'`
   - Plugin tools: **exact-call only** (catalog `command` is `null` with
     `commandUnavailableReason: "dynamic-plugin-tool"`)
6. **Handle dates and reminders correctly** (see below).
7. **Verify mutation output** — parse the single JSON document; confirm
   `success` / returned entity fields. Transport success is not domain
   success when the payload embeds `{ "error": "..." }`.
8. **Troubleshoot storage/profile/auth** without printing secrets.

## Discovery authority

Never hardcode a tool count. The live catalog is authoritative:

```bash
junban tools --json
# or: junban tools
```

Each entry includes `name` (raw registry name), `origin` (`builtin` or
`plugin`), raw `source` (`builtin` for core or the plugin ID), `command` or
`null`, `commandUnavailableReason`, `description`, and exact `inputSchema`.
Filter plugin tools with `origin == "plugin"`; do not infer provenance from
`source`, because `builtin` remains a compatible plugin ID.

## Safety rules

- Do not run destructive writes (`delete_task`, bulk deletes, recovery
  restore, storage migrate publication) against a user's real database unless
  they explicitly asked for that path and understand the effect.
- Prefer an isolated absolute `DB_PATH` (and `PLUGIN_DIR` when plugins matter)
  for smoke tests. Never point CLI/MCP at packaged desktop AppData.
- Source `pnpm cli` / `pnpm mcp` inject the **dev** profile. The installed
  `junban` binary and raw entrypoints default to **daily** unless env overrides
  them. These do **not** automatically share packaged desktop or shared served
  authority storage.
- Use full task/project/tag IDs from JSON output. Human list prefixes are not
  identifiers.
- `delete_task` / `junban delete` is permanent. Completion may generate
  recurrence occurrences — verify before bulk-complete.
- Never put API tokens in URLs, cookies, markdown examples, logs, or skill
  transcripts. Hosted Access always requires the 256-bit application token;
  Tailscale only controls network reachability.
- Diagnostics and error envelopes must not include task content beyond what
  the tool result itself returns.

## Dates and reminders

| Value shape                                         | Meaning                                         |
| --------------------------------------------------- | ----------------------------------------------- |
| `YYYY-MM-DD`                                        | Floating calendar date (not a timezone instant) |
| ISO-8601 datetime (e.g. `2026-07-27T15:30:00.000Z`) | Instant                                         |

Calendar "today" differs by transport:

- **CLI** process-local calendar (and human `junban list --today`)
- **MCP** static today/overdue/stats resources and default planning prompts use
  **UTC** because MCP cannot infer a remote browser timezone

Reminders use absolute ISO datetimes via `set_reminder` / `remindAt` (also
accepted on create/update where the schema allows). After setting, re-query
with `list_reminders` or `query_tasks` and check `remindAt`.

## CLI quick path

```bash
# Discover
junban tools --json | jq '.tools[] | {name, origin, source, command, commandUnavailableReason}'

# Create (direct alias)
junban create-task --title "Ship agent docs" --priority 2 --json

# Structured arrays/objects — use --input-json with raw property names
junban create-task --input-json '{"title":"Plan sprint","tags":["focus"],"priority":1}'

# Exact raw-name fallback (always authoritative)
junban tool call create_task --input-json '{"title":"Exact path"}'

# Query, remind, complete
junban query-tasks --status pending --json
junban set-reminder --task-id '<id>' --remind-at '2099-01-01T12:00:00.000Z'
junban complete-task --task-id '<id>'
```

Registry-backed commands always emit **exactly one JSON document on stdout**.
Bootstrap logs and diagnostics go to **stderr**. Failures use
`{ "error": string, "code": string }` with a nonzero exit when the transport
fails (unknown tool, validation, bootstrap/cleanup).

Details and more examples: [references/cli.md](references/cli.md).

## MCP quick path

Configure a client against the source checkout (replace the path):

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

Then: `tools/list` → inspect schemas → `query_tasks` / resources → mutate →
re-read to verify. Prefer resources such as `junban://tasks/today` for
read-only snapshots; remember their UTC day semantics.

Details: [references/mcp.md](references/mcp.md).

## Storage and profiles (no secrets)

| Surface                                | Typical data                                                  |
| -------------------------------------- | ------------------------------------------------------------- |
| `pnpm cli` / `pnpm mcp` (repo scripts) | Dev profile under the checkout (`./data/dev/...` by default)  |
| Installed `junban` binary              | Daily defaults or explicit `DB_PATH` / `STORAGE_MODE` you set |
| Packaged desktop + hosted browser      | One server-owned AppData SQLite database                      |

Rules:

- Packaged AppData has a **single owner**. Do not open it with CLI/MCP.
- Released CLI users should set an absolute dedicated `DB_PATH` (see CLI docs).
- When stable community-plugin discovery matters for the installed CLI, set an
  absolute `PLUGIN_DIR`. First-party CLI bundles only built-ins whose manifest
  declares exact `ai:tools` (currently timeblocking); their tools stay
  exact-call only after activation/permissions.

## Hosted access and auth (brief)

- Tailscale/MagicDNS controls **who can reach** the loopback-served UI/API.
- Junban's **API token** controls **who may read or mutate**.
- Junban does not validate Tailnet user identity headers and must not trust
  spoofable `X-Forwarded-*` / `Forwarded` headers as credentials.
- A correct token is validated **before** the invalid-credential throttle and
  clears that client-address failure bucket, so a peer sharing Tailscale
  Serve's loopback proxy address cannot lock out authorized clients.
- Enroll, reveal/copy, and rotate tokens only through supported Settings /
  host setup flows — never paste tokens into skill examples or chat logs.

## Troubleshooting checklist

1. Wrong empty database? Confirm `DB_PATH`, `JUNBAN_PROFILE`, and whether you
   used `pnpm cli` (dev) vs installed `junban` (daily defaults).
2. Tool missing? Run `junban tools` / MCP `tools/list`. Plugin tools appear
   only after plugin load + permissions; CLI direct built-ins do not load
   plugins, while `tools` / `tool call` do.
3. Validation errors? Compare flags to catalog `inputSchema`. Arrays/objects
   need `--input-json`. Do not mix the same property as a flag and inside
   `--input-json`. Booleans are exactly `true` / `false`.
4. Stdout parse failure? Ensure you read stdout only; logs are on stderr.
5. Auth 401/429 on hosted API? Confirm the current token (rotation invalidates
   the old one). Valid tokens bypass and clear invalid-failure lockout; keep
   trying invalid tokens will still throttle.

## Install this skill

```bash
npx skills add Artificial-Source/Junban@junban
```

From a checkout, agents may also discover `.agents/skills/junban/` locally
without a registry install.

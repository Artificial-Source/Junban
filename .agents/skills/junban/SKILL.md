---
name: junban
description: Use Junban MCP or CLI for local-first tasks. Prefer MCP resources for reads, exact UUIDs, scoped credentials, and never handle raw tokens.
---

# Junban agent skill

## Choose a surface

- **MCP (`junban-mcp`)** for a persistent session: discovery, multi-step reads, coordinated mutations.
- **CLI (`junban`)** for one-shot scripts and operator admin (`auth`, restore, rotate-token, hosts, diagnostics).

Both share one catalog and one HTTP owner path. Do not open SQLite directly.

## Credentials

- Create a scoped file credential: `junban auth create --name agent --scope read --scope write --write-token ./agent.token`
- Add `--scope data` only when export/backup is required.
- Point MCP/CLI at `--credential-file` / `JUNBAN_CREDENTIAL_FILE`. Never put tokens in chat, argv logs, tool args, or commits.
- Local MCP without `--server` verifies each connection against the key in private owner metadata before sending a bearer. A public instance ID is not sufficient.

## Read path

1. Prefer resources: `junban://today`, `junban://projects`, `junban://tags`, `junban://settings`, `junban://profile`, `junban://sync`.
2. Exact IDs: `junban://tasks/{task_id}`, `junban://projects/{project_id}`.
3. Use read tools when filters/cursors are needed (`list_tasks`, `get_catalog`, planning tools).
   Today includes overdue pending tasks. Use `as_of_date` from the owner and `due_on` for exactly that day; use `overdue:true` for pending overdue tasks. Pass `next_cursor` as `cursor` with the same filters and sort until there is no next cursor, before making any bulk changes.
4. Prompts `plan-my-day`, `triage-inbox`, and `weekly-review` need `read` only. Prompts assemble context and never mutate.

## Write path

- Use exact UUIDs from prior reads. No fuzzy name lookup.
- Civil dates: `YYYY-MM-DD`. Instants: RFC 3339 with offset/`Z`.
- Use `bulk_tasks` with the `schedule` action to change due dates (up to 500 unique IDs per call). Use `reschedule_reminder` to set the first reminder or replace it without changing the due date. Read back the exact affected IDs.
- Delete, restore, revoke, clear and rotation take the documented, operation-specific `confirm` value. Export and backup instead take `overwrite: true` only when replacing an existing file is intended.
- Prefer idempotent tools when retries are likely. Do not blindly retry restore.
- Operator-only tools (restore, token rotation, credential admin, hosts, diagnostics) are CLI-only and never listed over MCP.
- For MCP backups/exports the host must configure `--export-dir`; send only a bare output filename inside that dedicated directory. Do not use a tool argument to choose the root.

## Errors and revocation

- For an MCP result with `isError:true`, read the JSON text block in `content`: `{ "error": { "code", "message", ... } }`. Do not expect the successful result's `structuredContent`.
- After credential revoke, the next MCP list/call fails closed. Recreate a credential; do not cache authority.
- Keep stdout protocol-only for MCP. Never echo bearer material.

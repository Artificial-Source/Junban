# Junban MCP

Native `junban-mcp` stdio server over the shared CLI session, HTTP executor, and versioned automation catalog. Stdout is MCP JSON-RPC frames only. Diagnostics stay on stderr. There is no second database path and no detached daemon.

During connection, clients see the product name `junban-mcp` and its Junban package version.

## Install and build

```bash
cargo build --release -p junban-mcp
# binary: target/release/junban-mcp
```

Node is not required at runtime.

## Client configuration

### Local profile (auto-discover or temporary owner)

```json
{
  "mcpServers": {
    "junban": {
      "command": "/absolute/path/to/junban-mcp",
      "args": ["--data-dir", "/absolute/path/to/profile"]
    }
  }
}
```

Without `--server`, Junban verifies the profile directory is owned by the current user and not writable by other users. It reads the pin and operator token from that same directory without following links, and verifies the loopback owner's pinned TLS public key on each connection before sending the token. A public health response alone cannot authorize attachment. When no owner is available, MCP can acquire the exclusive profile lock and start one in-process API-only owner; it releases that owner on EOF or signal shutdown.

This uses operator authority on the local profile; it is not the scoped assistant configuration. Give assistants a scoped credential instead.

### Explicit server + scoped credential

Start with read-only access. On the computer running Junban, use the same profile directory as your server (the quickstart uses `./data`):

```bash
junban --data-dir ./data auth create --name agent --scope read --write-token ./agent.token
```

Point your MCP client at the credential file, not its contents. This example is for a client on the same computer; for a remote server use its actual HTTPS URL instead of the loopback address.

```json
{
  "mcpServers": {
    "junban": {
      "command": "/absolute/path/to/junban-mcp",
      "args": [
        "--server",
        "http://127.0.0.1:4219",
        "--credential-file",
        "/absolute/path/to/agent.token"
      ]
    }
  }
}
```

Rules:

- Explicit `--server` never uses the profile operator token.
- Credential file is required (`--credential-file` or `JUNBAN_CREDENTIAL_FILE`).
- Supplying either credential-file option without `--server` fails before MCP serves any tools.
- URL userinfo/fragments are rejected. Non-loopback targets require HTTPS. Redirects are never followed with a bearer attached.
- Raw tokens must never appear in argv logs, MCP results, resources, prompts, or chat.

## Scopes and authorization

Automation scopes are exact: `read`, `write`, and `data` do not imply each other. Start with `read`. Add `--scope write` when creating a credential only if you want the assistant to edit tasks or other workspace data. Add `--scope data` only for export or backup.

On every `tools/list`, `tools/call`, resource list/read, and prompt list/get, MCP asks the live server `GET /api/v1/auth/principal` for principal kind and scope names only (never ids/tokens). Local credential-file metadata is not trusted after connect.

| Principal                                  | Tools listed                   | Notes                                                     |
| ------------------------------------------ | ------------------------------ | --------------------------------------------------------- |
| Operator (local discovery/temporary owner) | All non-operator catalog tools | Operator-only recovery/security tools never appear in MCP |
| Automation `read`                          | Read tools only                | Resources and read prompts available                      |
| Automation `write`                         | Write tools only               | No resources or prompts (prompts need `read`)             |
| Automation `data`                          | Data tools only                | Requires a configured host export directory               |
| Revoked / invalid                          | Fail closed                    | Next list/call fails; no stale authorization              |

Guessed operator or out-of-scope tool names are rejected as unknown (`invalid_params`). For an authorized tool that fails, read the JSON error envelope from the text block in `content` when `isError` is true. It carries the sanitized code, message and available request or retry metadata. There is no `structuredContent` on these failures: that schema describes successful results.

Validation errors can also include sanitized field-specific `details` (for example, which task field needs correcting). Treat this map as optional: MCP omits it rather than sending a partial map if the encoded error text would exceed 16 KiB. Check `error.code` even when no details are present.

## Resources

Listed only when the live principal has `read`:

| URI                 | Contents                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `junban://profile`  | Profile revision summary                                                                              |
| `junban://sync`     | Sync epoch/revision                                                                                   |
| `junban://today`    | First page of pending tasks due today or overdue, with the owner's current civil date in `as_of_date` |
| `junban://projects` | Projects and exact UUIDs                                                                              |
| `junban://tags`     | Tags and exact UUIDs                                                                                  |
| `junban://settings` | Typed settings                                                                                        |

Templates (also require `read`):

| URI template                     | Contents                                |
| -------------------------------- | --------------------------------------- |
| `junban://tasks/{task_id}`       | Exact-ID task                           |
| `junban://projects/{project_id}` | Matching project plus its sections only |

URI forms are strict: exact path, UUID ids where required, no query/fragment/trailing segments. Serialized resource bodies are capped at 2 MiB.

## Prompts

| Prompt          | Required scopes | Optional args                                      |
| --------------- | --------------- | -------------------------------------------------- |
| `plan-my-day`   | `read`          | `date` (`YYYY-MM-DD`), `capacity` (1–1440 minutes) |
| `triage-inbox`  | `read`          | `limit` (1–100)                                    |
| `weekly-review` | `read`          | `date` (`YYYY-MM-DD`)                              |

Prompts return bounded instructions plus live JSON context gathered through shared read tools. They never mutate data themselves. Civil dates are validated as real calendar days. `plan-my-day` lists tasks due on the selected date (or Today when omitted). `weekly-review` stats use the `week_start`/`week_end` returned by planning. Unknown arguments are rejected.

## Tools

MCP exposes every shared catalog tool the live principal may use, excluding operator-only entries. Input/output JSON Schemas match the catalog exactly. Safety annotations set `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint=false`.

`tools/call` limits arguments after JSON decode and the complete serialized `CallToolResult` to 2 MiB each. An oversized success becomes a small `result_too_large` tool error. Local planning validates arguments once, preserving the operation ID. Destructive variants such as deleting unfinished time blocks require `confirm:"delete"`; preview and ordinary moves do not.

### Read before writing

- For tasks due exactly today, read `as_of_date` from `junban://today` and call `list_tasks` with `due_on` set to that date and `status:"pending"`. For pending overdue tasks, query with `overdue:true`. `status` also accepts `completed`, `cancelled`, or a comma-separated combination; omitting it adds no status filter beyond the view.
- Follow `next_cursor` with the same filters and sort until it is absent or null. Gather the exact task UUIDs before mutating any of them. To resolve a named task, search and check the returned titles; resolve destination project and tag UUIDs with resources or `get_catalog`.
- `bulk_tasks` schedules due dates for up to 500 unique IDs per call. In the catalog example replace `task_ids` with the matching IDs and change `action.schedule.due_date` to the requested date. `reschedule_reminder` instead sets a task's first reminder or replaces an existing one, without moving its due date. Supply `remind_at` as an RFC 3339 instant with an offset or `Z`. Read back the affected IDs after either write.
- `create_task` can set the first `due_date` and a Junban `recurrence_rule` such as `every 2 weeks`, `weekly`, or `weekdays`. Dates and colors in schema examples are ordinary input values: choose a real `YYYY-MM-DD` for the request and use `#RRGGBB` for a project or tag color.
- `list_time_slots` takes one optional `date`. `replace_time_slot_tasks` reorders the entire existing membership: pass each current ID exactly once. Use `append_time_slot_task` and `remove_time_slot_task` to change the members.
- `preview_import` does not write. Review its drafts and warnings, then pass its `content_fingerprint` as `fingerprint` to `apply_import` with exactly the same `content` and `format`. If the file changed, preview again.

**Choose a download directory on the host.** To allow `export_tasks` and `create_backup`, start `junban-mcp` with `--export-dir /absolute/path/to/private-exports`, pointing to an existing, dedicated owner-private directory. Tool input supplies a bare filename such as `tasks.json`, not a path or an authority to choose another directory. Without a configured root, a `data` grant alone does not authorize writing a local file. Interactive CLI output paths are not subject to this MCP-only rule.

For genuinely disk-staged data tools (`export_tasks`, `create_backup`), if the request carries a progress token, MCP emits bounded start and completion progress notifications only after local planning/wrapper validation succeeds and immediately before disk-staged dispatch. Invalid staged inputs therefore produce zero progress frames. Import preview/apply are bounded in-memory operations and do not emit staged progress.

## Lifecycle and secrecy

- Stdout: MCP JSON-RPC frames only. Never print tokens, bearer headers, or human diagnostics there.
- Stderr: tracing/diagnostics only.
- EOF on stdin, SIGINT, and SIGTERM cancel the service, shut down the shared session/temporary owner, release the profile lock, and remove or leave safely recoverable runtime metadata.
- Request cancellation covers live principal discovery, session-mutex acquisition, and tool/resource/prompt execution so a cancelled request cannot block following calls, EOF/signal shutdown, or owner lock release. Once an HTTP mutation has already been admitted server-side, the client treats the outcome as unknown; server idempotency and cleanup remain authoritative and cancellation does not guarantee removal of server-staged files mid-flight.

## Related docs

- [`cli.md`](cli.md): catalog, ergonomic commands, credential creation
- [`security.md`](security.md): bearer, scopes, and secret handling
- [`architecture.md`](architecture.md): ownership and crate boundaries
- [`.agents/skills/junban/SKILL.md`](../.agents/skills/junban/SKILL.md): agent usage skill

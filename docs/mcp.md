# Connect an assistant to Junban

An assistant can read your tasks without being allowed to change them. That is the default: `junban-mcp` offers no tool that changes your workspace until you [turn writes on](#let-the-assistant-make-changes). Its provider may see what it reads. Junban's built-in AI can stay off. Keep Junban running.

## Explicit server + scoped credential

1. On the computer running Junban, build the two matching tools from source: `cargo build --locked --release -p junban-cli -p junban-mcp`. They are in `target/release` (`.exe` on Windows). The desktop package doesn't install them.
2. **Outside the assistant**, choose a new filename in an existing private folder outside the checkout. Create a read-only credential for **the same workspace as the app**:

   ```sh
   ./target/release/junban --data-dir ./data auth create --name assistant --scope read --write-token /absolute/private/assistant.token
   ```

   Replace the private path. For default desktop or a [managed Linux installation](setup.md#install-a-managed-browser-workspace-on-linux), omit `--data-dir ./data`; for the [hosted source example](setup.md#run-the-hosted-server) run in the same checkout. Keep the credential ID. Give the client the file's path, **not** its contents, the profile's `access-token`, or the browser connection link.

3. Configure one of the clients below. Use the actual server address from **Settings → Hosted** if the port differs. For a different computer, run the matching `junban-mcp` on the **client** computer, transfer only the scoped credential file privately, and use its path there and Junban's private HTTPS address.

### Claude Desktop

Open **Settings → Developer → Edit Config**. Add this `junban` entry under `mcpServers`, preserving other entries. Replace both absolute paths, save, then completely quit and reopen Claude. On Windows use forward slashes or doubled backslashes in paths.

```json
{
  "mcpServers": {
    "junban": {
      "command": "/absolute/path/to/junban-mcp",
      "args": [
        "--server",
        "http://127.0.0.1:4219",
        "--credential-file",
        "/absolute/private/assistant.token"
      ]
    }
  }
}
```

### Codex

Add this entry to your personal `~/.codex/config.toml`, using your actual paths and Junban address. Start a new session and use `/mcp` to check the connection.

```toml
[mcp_servers.junban]
command = "/absolute/path/to/junban-mcp"
args = ["--server", "http://127.0.0.1:4219", "--credential-file", "/absolute/private/assistant.token"]
```

**Other clients:** choose a local command (**stdio**), with the same executable and four arguments. Junban's web address is **not** an HTTP MCP endpoint. See the client guides for [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers) and [Codex](https://developers.openai.com/codex/mcp/).

### Try it and disconnect

Add a recognizable task in Today, then ask: **“Show me what's due today, including anything overdue. Don't change any tasks.”** Check for your task and that edit tools aren't offered. Missing tasks? Check the profile, port and credential. Scope limits this connection, not independent access the assistant already has to your computer.

### Let the assistant make changes

Two things must both be true before the assistant can create, edit or delete:

1. The credential has the `write` scope. Create a new one with `--scope read --scope write`.
2. The client starts `junban-mcp` with `--allow-writes`. Add it to the `args` list above.

Without `--allow-writes` the write tools are not listed and cannot be called, whatever the credential allows. This matters because an assistant acts on what it reads: a task title or an imported note can contain instructions, and an assistant that follows them should find nothing that can change your data.

With writes on, a tool that deletes takes a `confirm` word such as `confirm:"delete"`. The assistant writes that word itself, so it only catches a mistaken call. It is not a security control.

If your client can show an MCP elicitation form, Junban also asks **you** before each delete and before every undo, because undoing a creation deletes what was created. The question shows the whole request. For a list, such as the tasks of a bulk delete, it gives the count first and then every entry, with nothing left out. Junban refuses with `confirmation_declined` unless you allow it.

If your client has no elicitation, or offers only URL elicitation, Junban cannot ask you. A delete or an undo then runs on the assistant's request alone. Use your client's own tool approval for those calls (Junban marks them destructive), or leave writes off.

To disconnect, run these yourself in the same checkout, using the same profile as above. Replace `ID` with the credential ID. Remove the entry from the client configuration.

```sh
./target/release/junban --data-dir ./data auth list
./target/release/junban --data-dir ./data auth revoke ID --confirm revoke
```

### For operators: local discovery

`junban-mcp --data-dir /absolute/path/to/profile` uses **operator authority**, not a scoped assistant connection. It still offers only read tools unless you add `--allow-writes`. It verifies the private profile and the running loopback owner's TLS key before sending the operator token. With no owner it can acquire the profile lock and start a temporary owner for the session.

With `--server`, MCP requires `--credential-file` or `JUNBAN_CREDENTIAL_FILE`. It sends the bearer in that file; it does not verify that you chose a scoped credential. A file without `--server` is rejected. Use HTTPS off loopback. Userinfo, fragments and redirects are rejected.

## Scopes and authorization

Automation scopes are exact: `read`, `write`, and `data` do not imply each other. Start with `read`. Add `--scope write` when creating a credential only if you want the assistant to edit tasks or other workspace data, and start `junban-mcp` with `--allow-writes`. Add `--scope data` only for export or backup.

MCP checks live authority when discovering or executing authorized operations; it does not cache a credential's scopes as permission to keep using it. Invalid or unknown tool names can be rejected before a principal lookup.

| Principal                                  | Tools listed                                                                 | Notes                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------- | --------------------------------------------- |
| Operator (local discovery/temporary owner) | Read tools; write tools need `--allow-writes`; downloads need `--export-dir` | Recovery/security tools never appear in MCP   |
| Automation `read`                          | Read tools only                                                              | Resources and read prompts available          |
| Automation `write`                         | Write tools only, and only with `--allow-writes`                             | No resources or prompts (prompts need `read`) |
| Automation `data`                          | Data tools only                                                              | Requires a configured host export directory   |
| Revoked / invalid                          | Fail closed                                                                  | Next list/call fails; no stale authorization  |

Guessed operator or out-of-scope tool names, and write tools the host did not turn on, are rejected as unknown (`invalid_params`). For an authorized tool that fails, read the JSON error envelope from the text block in `content` when `isError` is true. It carries the sanitized code, message and available request or retry metadata. There is no `structuredContent` on these failures: that schema describes successful results.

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

| Prompt          | Required scopes | Optional args                                       |
| --------------- | --------------- | --------------------------------------------------- |
| `plan-my-day`   | `read`          | `date` (`YYYY-MM-DD`), `capacity` (60–1440 minutes) |
| `triage-inbox`  | `read`          | `limit` (1–100)                                     |
| `weekly-review` | `read`          | `date` (`YYYY-MM-DD`)                               |

Prompts return bounded instructions plus live JSON context gathered through shared read tools. They never mutate data themselves. Civil dates are validated as real calendar days. `plan-my-day` lists tasks due on the selected date (or Today when omitted). `weekly-review` stats use the `week_start`/`week_end` returned by planning. Unknown arguments are rejected.

## Tools

MCP offers tools allowed by the live principal, never operator-only tools. Tools that change the workspace are **absent** without a host `--allow-writes`, and download tools are **absent** without a host `--export-dir`, even for an operator. Download inputs accept a bare filename, not an arbitrary CLI output path. Import preview and apply require `write` and `--allow-writes`, not an export directory.

`tools/call` limits arguments after JSON decode and the complete serialized `CallToolResult` to 2 MiB each. An oversized success becomes a small `result_too_large` tool error. Local planning validates arguments once, preserving the operation ID. Destructive variants such as deleting unfinished time blocks require `confirm:"delete"`; preview and ordinary moves do not.

A call that carries the `confirm` word, and every `undo_operation` call, is put to the person when the client declares the `elicitation` capability with form mode. A capability that names no mode means forms. A client that declares only `url` mode is treated like one without elicitation: the call runs without a question. The message is never shortened: it gives the length of each list argument, then every argument in full. On protocol versions before `2026-07-28` Junban sends an `elicitation/create` request and waits. From `2026-07-28` it returns `resultType: "input_required"` with one `inputRequests.confirm` entry, and the client repeats the call with the answer in `inputResponses.confirm`. Only `action: "accept"` with `allow: true` proceeds. Anything else, or a failed request, ends the call without running the tool.

### Read before writing

- For tasks due exactly today, read `as_of_date` from `junban://today` and call `list_tasks` with `due_on` set to that date and `status:"pending"`. For pending overdue tasks, query with `overdue:true`. `status` also accepts `completed`, `cancelled`, or a comma-separated combination; omitting it adds no status filter beyond the view. `junban://today` and `list_tasks` with `view:"today"` also return `completed_today`, the number of tasks finished on `as_of_date`.
- Follow `next_cursor` with the same filters and sort until it is absent or null. Gather the exact task UUIDs before mutating any of them. To resolve a named task, search and check the returned titles; resolve destination project and tag UUIDs with resources or `get_catalog`.
- `bulk_tasks` schedules due dates for up to 500 unique IDs per call. In the catalog example replace `task_ids` with the matching IDs and change `action.schedule.due_date` to the requested date. `reschedule_reminder` instead sets a task's first reminder or replaces an existing one, without moving its due date. Supply `remind_at` as an RFC 3339 instant with an offset or `Z`. Read back the affected IDs after either write.
- `create_task` can set the first `due_date` and a Junban `recurrence_rule` such as `every 2 weeks`, `weekly`, or `weekdays`. Dates and colors in schema examples are ordinary input values: choose a real `YYYY-MM-DD` for the request and use `#RRGGBB` for a project or tag color.
- `list_time_slots` takes one optional `date`. `replace_time_slot_tasks` reorders the entire existing membership: pass each current ID exactly once. Use `append_time_slot_task` and `remove_time_slot_task` to change the members.
- `preview_import` does not write. Review its drafts and warnings, then pass its `content_fingerprint` as `fingerprint` to `apply_import` with exactly the same `content` and `format`. If the file changed, preview again.

**Choose a download directory on the host.** To allow `export_tasks` and `create_backup`, start `junban-mcp` with `--export-dir /absolute/path/to/private-exports`, pointing to an existing, dedicated owner-private directory. Tool input supplies a bare filename such as `tasks.json`, not a path or an authority to choose another directory. Without a configured root, a `data` grant alone does not authorize writing a local file. Interactive CLI output paths are not subject to this MCP-only rule.

With a progress token, a disk-staged download sends start after local validation and completion after successful execution. Invalid inputs send neither notification. In-memory import preview/apply do not report disk-staging progress.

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

# Junban CLI

Native `junban` client for the Rust authority. CLI and MCP share one session, HTTP executor, and versioned automation catalog. There is no second database path and no detached daemon.

## Install and build

```bash
cargo build --release -p junban-cli
# binary: target/release/junban
```

Node is not required at runtime.

## Profile and target selection

| Flag / env                                            | Purpose                                                     |
| ----------------------------------------------------- | ----------------------------------------------------------- |
| `--data-dir <path>`                                   | Private profile directory (same default as `junban-server`) |
| `--server <url>`                                      | Explicit remote/local base URL                              |
| `--credential-file <path>` / `JUNBAN_CREDENTIAL_FILE` | Bearer file for explicit `--server`                         |
| `--json`                                              | Emit exactly one JSON value on stdout                       |

Discovery rules:

1. Without `--server`, read the TLS key pin and operator token from the same verified, current-user-owned profile directory. Linked authority files and directories writable by other users are rejected. Verify the pinned loopback key on every connection before sending the token. A matching public health response alone is not proof of ownership.
2. If no owner is available, start one in-process API-only owner (`LocalApiOwner`) only after acquiring the exclusive profile lock. It shuts down when the command exits. A failed identity check never falls back to sending the operator token over unverified HTTP.
3. Explicit `--server` never uses the operator token. It requires a credential file, rejects URL userinfo/fragments, requires HTTPS off-loopback, and never follows redirects.
4. Supplying a credential file via the flag or environment without `--server` is an error; it never selects the operator token.

## Catalog discovery

```bash
junban tools list
junban tools list --scope read
junban --json tools list
junban tool call create_task --input '{"title":"Buy milk"}'
junban tool call create_task --input @./create.json
junban tool call export_tasks --input '{"format":"json"}' --output ./tasks.json
```

`tools list --json` prints:

```json
{ "version": 1, "tools": [/* deterministic order by name */] }
```

Each tool has a stable OpenAPI operation-id name, description, self-contained input and result JSON Schemas, required access (`read` / `write` / `data` / `operator`), read/mutation kind, timeout class, and safety annotations. Look for `examples` in `input_schema` and replace example UUIDs with IDs read from your workspace. The catalog exposes **87** operations covering tasks, organization, parsing, user reminders, planning, timeblocking, settings/sync, import/export/backup, and operator controls. Reminder delivery, event streams, principal discovery, backup rehearsal, recurrence preview, and raw credential creation are intentionally excluded. Credentials are created only through the secret-safe `auth create --write-token` flow. MCP consumes the same catalog; see [`mcp.md`](mcp.md).

Export and backup tools use HTTP reads but are marked destructive because they write files. They refuse to replace an existing file unless you opt in with `--overwrite` (or `overwrite: true` in generic tool JSON), not `--confirm`. Their output is owner-private, streamed to a same-directory temporary file, and atomically published.

Native CSV exports use `tags_json_v2`, a JSON array of tag names, so a comma or semicolon in a name round-trips. Older `tags` columns retain their delimiter rules. Native Markdown exports start with `<!-- junban_tasks: markdown v2 -->` to distinguish indented multiline descriptions from ordinary unmarked Markdown. Keep the header when reimporting an export. Both LF and CRLF documents are supported; the header's line ending determines the separator for description blocks. Neither format is a complete profile backup.

## Ergonomic commands

All of these reduce to the shared catalog/session:

| Command                                                                               | Notes                                                                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `task list\|get\|add\|edit\|complete\|uncomplete\|cancel\|reopen\|delete\|bulk\|undo` | Exact task UUIDs; civil dates `YYYY-MM-DD`                                                                   |
| `project list\|add\|edit\|archive\|delete`                                            | Exact project UUIDs                                                                                          |
| `tag list\|add\|edit\|delete`                                                         | Exact tag UUIDs                                                                                              |
| `reminder list\|snooze\|dismiss`                                                      | Requires `--task-id`; `snooze` sets the first or replaces an existing reminder without changing the due date |
| `plan daily\|end-of-day\|weekly\|nudges\|eat-the-frog\|task-jar\|dopamine`            | Optional `--date`                                                                                            |
| `plan calendar\|stats`                                                                | Require inclusive `--from` and `--to` civil dates                                                            |
| `data export\|import-preview\|import\|backup\|restore`                                | File paths for bodies/artifacts                                                                              |
| `status`                                                                              | Owner connectivity                                                                                           |
| `auth create\|list\|revoke`                                                           | Operator credential admin                                                                                    |
| `server hosts get\|set`                                                               | Host allowlist                                                                                               |
| `server rotate-token`                                                                 | Writes new operator token to `--write-token` only                                                            |
| `server diagnostics get\|clear`                                                       | Operator diagnostics ring                                                                                    |
| `server maintenance`                                                                  | Maintenance/restart status                                                                                   |
| `server recovery status`                                                              | Recovery-mode probe                                                                                          |

`server hosts get` distinguishes the effective allowlist (`hosts`), listener/command-line authorities (`cli_hosts`), and editable hostnames (`custom_hosts`). `server hosts set` replaces **only** the custom list. Enter hostnames, not URLs or `host:port` values; listener authorities stay effective without being copied into that list.

Examples:

```bash
junban task add "Return library books" --due-date 2030-01-15
junban --json task list --view today
junban --json tool call list_tasks --input '{"status":"pending","due_on":"2030-01-15"}'
junban project add "Finance" --color '#2D6A4F'
junban plan daily --date 2030-01-15
junban plan calendar --from 2030-01-14 --to 2030-01-20
junban plan stats --from 2030-01-14 --to 2030-01-20
junban data export --format json --output ./tasks.json
junban data backup --output ./profile.junban-backup
junban data restore --input ./profile.junban-backup --confirm restore
```

Human mutations print one compact receipt with the event, exact resource ID, revision, and operation ID; lists and planning commands print bounded rows/summaries. Use `--json` for complete typed documents and automation, or generic `tool call` when directly inspecting catalog payloads.

### Import in two steps

Preview without writing. Review `warnings` and `drafts`, then copy the returned `content_fingerprint` into `--fingerprint`. Keep the same file bytes and format between the two commands. Preview again after editing the file.

```bash
junban --json data import-preview --format markdown --file ./tasks.md
# Set FINGERPRINT to the content_fingerprint from the reviewed JSON response.
junban data import --format markdown --file ./tasks.md --fingerprint "$FINGERPRINT"
```

## JSON and error contract

- Success with `--json`: exactly one JSON value on stdout, trailing newline, nothing else.
- `--json --help` and `--json --version` succeed with `{"help":"…"}` and `{"version":"…"}`, respectively; no server is needed.
- Failure with `--json`: exactly one JSON object `{"error":{"code","message",...}}` on stdout; exit code non-zero.
- Command-line parse failures use `error.code: "argument_parse_failed"` and a top-level `usage` command. Neither includes raw argument values.
- Human mode: concise stdout for success; diagnostics on stderr.
- Error fields may include `request_id`, `retryable`, and `details` when the server provided them.
- Exit codes: `0` success, `1` runtime, `2` usage, `3` busy, `4` auth.

Raw backup/export bytes never mix with JSON stdout. Download tools require an `output_path` (or `--output`) and refuse overwrite unless `overwrite=true` / `--overwrite`. Export, backup and restore paths passed through the JSON tool interface must be valid UTF-8. The CLI rejects an unrepresentable path before opening a session; it never substitutes a different filename.

If publication succeeds but the directory cannot be synced, `output_durability_uncertain` means the new file may already be visible. Inspect the destination rather than blindly repeating the command with `--overwrite`.

## IDs, dates, and instants

- Resource IDs are exact UUID strings. There is no fuzzy project/tag name lookup.
- For a task named in a request, use `list_tasks` with `search`, check for an exact title match and resolve its ID. Use `get_catalog` for project/tag IDs.
- Civil dates use `YYYY-MM-DD`.
- Today includes overdue pending tasks. For an exact day, use `due_on` with the date you want, or use the owner's `as_of_date` from a task-list response for today. `status` accepts `pending`, `completed`, `cancelled` or a comma-separated combination; omitting it adds no filter beyond the selected view. Follow `next_cursor` with the same filters and sort before mutating a set of tasks.
- Instants use RFC 3339 with an offset or `Z`.

## Destructive confirmation

Non-interactive only. No browser or native prompts.

| Action                       | Flag                     |
| ---------------------------- | ------------------------ |
| delete                       | `--confirm delete`       |
| restore                      | `--confirm restore`      |
| clear diagnostics            | `--confirm clear`        |
| rotate operator token        | `--confirm rotate-token` |
| revoke automation credential | `--confirm revoke`       |

Generic `tool call` uses the same `confirm` field inside JSON input when the catalog requires it. Bulk task deletion and the delete variant of time-block replanning require `confirm:"delete"`; ordinary moves do not. The wrapper consumes the confirmation before sending the HTTP request.

## Credentials

```bash
junban auth create --name agent --scope read --scope write --write-token ./agent.token
junban auth list
junban auth revoke <credential-id> --confirm revoke
```

Creation writes the one-time secret only to `--write-token` (owner-private, never overwrites). Stdout/JSON never include the raw token. Explicit remote use:

```bash
junban --server https://junban.example --credential-file ./agent.token --json task list
```

## Operator rotation, restore, and restart

`server rotate-token` requires a UTF-8 `--write-token` path. An unrepresentable path is rejected before opening a session or changing the credential. The command reserves the owner-private destination and persists its operation ID before contacting the server. If the result is ambiguous or the final token write fails, rerun the same command with the same path; Junban replays the durable receipt and writes the exact issued token. Do not delete the empty reservation or its adjacent pending-state file while recovery is pending.

- `token_path_durability_uncertain` during `auth create`: the private name may be present; no server registration was attempted.
- `token_rotation_durability_uncertain`: resume using the same output path.
- `token_rotation_cleanup_failed`: retry with that same path to finish cleanup.
- `token_rotation_cleanup_durability_uncertain`: use the token already saved; do not initiate a new rotation just to clear the warning.

`data restore` is operator-only, never auto-retried, and returns `restart_required: true` on success. If it returns `restore_outcome_unknown`, do not repeat it blindly: restart Junban and inspect maintenance/recovery status first. After a successful restore, restart the owning server/process before normal traffic.

## Troubleshooting

| Symptom                          | Likely cause                                                              |
| -------------------------------- | ------------------------------------------------------------------------- |
| `profile_busy`                   | Another process holds the profile lock without reachable runtime metadata |
| `server_cleartext_forbidden`     | Non-loopback `--server` used `http://`                                    |
| `credential_file_required`       | Explicit `--server` without credential file                               |
| `confirmation_required`          | Missing destructive `--confirm` value                                     |
| `output_exists`                  | Download path exists; pass `--overwrite` / `overwrite=true`               |
| `redirect_rejected`              | Target issued a redirect; bearer is never followed                        |
| `token_rotation_outcome_unknown` | Rerun rotation with the same output path to replay its durable receipt    |
| `restore_outcome_unknown`        | Restart and inspect maintenance/recovery status before any retry          |

See also [`architecture.md`](architecture.md), [`security.md`](security.md), and [`setup.md`](setup.md).

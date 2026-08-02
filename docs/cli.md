# Junban CLI

Native `junban` client for the Phase 1–4 Rust authority. CLI and the later MCP adapter share one session, HTTP executor, and versioned automation catalog. There is no second database path and no detached daemon.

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

1. Without `--server`, read private `runtime.json`, require loopback, probe `/api/v1/health`, and match `instance_id` before loading the operator token.
2. If discovery fails, start one in-process API-only owner (`LocalApiOwner`) after acquiring the exclusive profile lock. The owner shuts down when the command exits.
3. Explicit `--server` never uses the operator token. It requires a credential file, rejects URL userinfo/fragments, requires HTTPS off-loopback, and never follows redirects.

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

Each tool has a stable OpenAPI operation-id name, description, self-contained input JSON Schema, optional output schema, required access (`read` / `write` / `data` / `operator`), read/mutation kind, timeout class, and safety annotations. The catalog currently exposes **88** operations covering tasks, organization, parsing, user reminders, planning/motivation, timeblocking, settings/sync, import/export/backup, and operator controls. Reminder delivery lease/claim/settle and SSE streams are intentionally excluded.

## Ergonomic commands

All of these reduce to the shared catalog/session:

| Command                                                                                     | Notes                                               |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `task list\|get\|add\|edit\|complete\|uncomplete\|cancel\|reopen\|delete\|bulk\|undo`       | Exact task UUIDs; civil dates `YYYY-MM-DD`          |
| `project list\|add\|edit\|archive\|delete`                                                  | Exact project UUIDs                                 |
| `tag list\|add\|edit\|delete`                                                               | Exact tag UUIDs                                     |
| `reminder list\|snooze\|dismiss`                                                            | Requires `--task-id`; snooze needs RFC 3339 instant |
| `plan daily\|end-of-day\|weekly\|calendar\|stats\|nudges\|eat-the-frog\|task-jar\|dopamine` | Optional `--date`                                   |
| `data export\|import-preview\|import\|backup\|restore`                                      | File paths for bodies/artifacts                     |
| `status`                                                                                    | Owner connectivity                                  |
| `auth create\|list\|revoke`                                                                 | Operator credential admin                           |
| `server hosts get\|set`                                                                     | Host allowlist                                      |
| `server rotate-token`                                                                       | Writes new operator token to `--write-token` only   |
| `server diagnostics get\|clear`                                                             | Operator diagnostics ring                           |
| `server maintenance`                                                                        | Maintenance/restart status                          |
| `server recovery status`                                                                    | Recovery-mode probe                                 |

Examples:

```bash
junban task add "Ship Wave 2" --due-date 2030-01-15
junban --json task list --view today
junban task complete <task-uuid>
junban task delete <task-uuid> --confirm delete
junban project add "Rewrite"
junban plan daily --date 2030-01-15
junban data export --format json --output ./tasks.json
junban data backup --output ./profile.junban-backup
junban data restore --input ./profile.junban-backup --confirm restore
```

## JSON and error contract

- Success with `--json`: exactly one JSON value on stdout, trailing newline, nothing else.
- Failure with `--json`: exactly one JSON object `{"error":{"code","message",...}}` on stdout; exit code non-zero.
- Human mode: concise stdout for success; diagnostics on stderr.
- Error fields may include `request_id`, `retryable`, and `details` when the server provided them.
- Exit codes: `0` success, `1` runtime, `2` usage, `3` busy, `4` auth.

Raw backup/export bytes never mix with JSON stdout. Download tools require an `output_path` (or `--output`) and refuse overwrite unless `overwrite=true` / `--overwrite`.

## IDs, dates, and instants

- Resource IDs are exact UUID strings. There is no fuzzy project/tag name lookup.
- Civil dates use `YYYY-MM-DD`.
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

Generic `tool call` uses the same `confirm` field inside JSON input when the catalog marks the tool destructive.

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

## Operator restore and restart

`data restore` is operator-only, never auto-retried, and returns `restart_required: true` on success. After restore, restart the owning server/process before normal traffic.

## Troubleshooting

| Symptom                      | Likely cause                                                              |
| ---------------------------- | ------------------------------------------------------------------------- |
| `profile_busy`               | Another process holds the profile lock without reachable runtime metadata |
| `server_cleartext_forbidden` | Non-loopback `--server` used `http://`                                    |
| `credential_file_required`   | Explicit `--server` without credential file                               |
| `confirmation_required`      | Missing destructive `--confirm` value                                     |
| `output_exists`              | Download path exists; pass `--overwrite` / `overwrite=true`               |
| `redirect_rejected`          | Target issued a redirect; bearer is never followed                        |

See also [`architecture.md`](architecture.md), [`security.md`](security.md), and [`setup.md`](setup.md).

# Data model and change recipes

Read [the request flow](architecture.md#follow-one-click-add-a-task) before adding a new path. Start at the layer that owns the rule, then follow its existing callers. The checked-in [schema builder and migration history](../crates/junban-storage/src/migration.rs), not this overview, specify the exact columns, constraints and indexes.

## What persists

| Area                              | Relationships and invariants                                                                                                                                                                                                                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tasks and organization            | Tasks can belong to a project, section or parent task. `task_tags` links tasks to tags; `comments` and directed `task_relations` attach to tasks. Templates and saved filters are reusable definitions, not additional live task stores.                                                                   |
| Time and planning                 | A due date is a civil day. A scheduled local time needs a timezone; recurrence retains its anchor. Reminder occurrences and delivery leases are distinct from the task. Time slots, their ordered task assignments and time blocks represent planned time.                                                 |
| Commit history                    | `app_state` tracks the workspace revision; receipts, activity, durable events and supported undo records serve different purposes. A reconnect reads committed events or resynchronizes. The notification queue isn't a log.                                                                               |
| Preferences and optional features | `app_settings` stores validated JSON. AI sessions, messages, runs, memories and approvals have separate tables. Plugin generations, trust, grants, settings, KV, invocation receipts and event cursors persist independently of the child process.                                                         |
| Outside SQLite                    | The lock and runtime discovery record, operator token, automation credential registry, AI secrets, content-addressed plugin packages and up to 7 automatic daily backups are private profile files. They aren't task fields. Browser-local speech downloads and device preferences belong to that browser. |

A [workspace backup](backup-restore.md) is not a copy of the whole profile directory. Restore validates the format, schema and logical contents, replaces the workspace, invalidates old history and requires a restart. Do not promise secrets, installed packages or previous plugin activation come back with restored rows. Never copy a live database without its WAL and call that a backup.

## Add a task field

1. Define meaning, validation, default and clearing semantics in [task.rs](../crates/junban-domain/src/task.rs) and [values.rs](../crates/junban-domain/src/values.rs). Distinguish an omitted patch field (“unchanged”) from a field explicitly cleared. Decide whether it belongs on a list projection, detail, template or query; not all fields do.
2. Follow [application requests](../crates/junban-app/src/requests.rs) through [the service](../crates/junban-app/src/service.rs) and [repository port](../crates/junban-app/src/ports.rs). For a stored column, [add a forward migration](#add-a-migration). Extend [storage writes](../crates/junban-storage/src/task_ops.rs), [row mapping](../crates/junban-storage/src/rows.rs) and the queries that actually return it. Include the field in canonical mutation input, undo material and transfer/backup validation where applicable. Check retry, reopen, undo and export/import with a non-default value.
3. Update [HTTP DTOs](../crates/junban-server/src/dto.rs) and the handler; regenerate the OpenAPI document and TypeScript as described below. Update the [client](../src/ui/api/client.ts) and the editor and views that display the field. Test a round trip from a real supported surface, not just serialization in isolation. Review CLI/MCP, AI and plugin contracts before deliberately exposing it there.

## Add an API endpoint

Route and OpenAPI registration both live in [server/lib.rs](../crates/junban-server/src/lib.rs). Put DTOs and the annotated handler next to their peers. Set the method/path access policy in [authz.rs](../crates/junban-server/src/authz.rs); include negative tests for the wrong principal and a mutation replay test for a retryable write. Delegate domain work to the application service. Don't expose an endpoint to an assistant just because it exists: the [automation catalog](../crates/junban-cli/src/catalog/mod.rs) separately controls that surface.

Use the `contract:generate` package script to update [OpenAPI](../openapi/junban-v1.json) and [generated TypeScript](../src/ui/api/generated.ts) together. Review the resulting public diff. The `contract:check` script in [package.json](../package.json) regenerates privately and compares bytes. Never fix drift by editing generated types.

## Add a migration

In [migration.rs](../crates/junban-storage/src/migration.rs), follow `migrate_for_owner` and `CURRENT_SCHEMA_VERSION` (currently 7). There is no SQL-file discovery or separate migration CLI. With the profile lock held, the owner rejects a newer schema, snapshots a supported existing profile before writing, applies pending versions and records each in `schema_migrations` within an immediate transaction. It verifies the expected schema, foreign keys and integrity before commit. Fresh installation traverses the migrations too; desktop defaults apply only during fresh desktop initialization.

Add the next forward step and dispatch, including snapshot selection and final-schema validation. Review [backup validation](../crates/junban-storage/src/backup_ops.rs): storage version, portable backup format and HTTP contract version are distinct. Preserve real older fixtures, including [the original schema](../crates/junban-storage/tests/fixtures/schema-v1-original.sql). Cover populated upgrade and fresh creation, open the upgraded profile again, and exercise rollback and the retained private SQLite snapshot on failure. Reject unknown future versions rather than guessing or downgrading. A pre-migration `.sqlite3` file is not a portable `.junban-backup`.

## Add a setting

First choose its owner: workspace behavior shared across windows belongs in [domain settings](../crates/junban-domain/src/settings.rs); device-only state such as a microphone choice does not. For workspace preferences, define the default, validation and partial-update semantics, then follow [settings_ops](../crates/junban-storage/src/settings_ops.rs) through the DTO, settings route and [settings save hook](../src/ui/views/settings/useSettingsSave.ts). Change the appropriate settings tab and the code that consumes the confirmed value. Check old stored JSON, fresh hosted/desktop defaults, refresh in a second client, and backup/restore. Keep secrets out of settings, events and receipts.

`AppSettings::default_settings()` is what a **new** profile is given, and it matches the Standard choice in [workspace presets](../src/ui/lib/workspacePresets.ts). Changing it must never change a profile someone already uses: stored settings are only read, and a section missing from older stored JSON gets its own `serde` default (everything enabled) rather than the new-profile default.

## Add a plugin capability

A new guest call crosses several trust boundaries. Follow a real one: [`host-completions`](../crates/junban-plugin-sdk/wit/history.wit) is a read-only interface using the existing `tasks:read` capability; a new method does **not** automatically need a new permission. For new authority, update the typed [manifest](../crates/junban-plugin-sdk/src/manifest.rs), [permission rules](../crates/junban-plugin-sdk/src/permission.rs), [interface-to-capability mapping](../crates/junban-plugin-sdk/src/authority.rs), and [component inspection](../crates/junban-plugin-sdk/src/component.rs). Keep source permissions, signed manifest and actual imports consistent.

For interface changes, update the WIT and the matching digest pin in the [body generator](../crates/junban-plugin-sdk/src/bin/junban-plugin-body-codegen.rs). Regenerate matching Rust types and host adapters with `cargo run --locked -p junban-plugin-sdk --features codegen --bin junban-plugin-body-codegen`; append `-- --check` to verify without writing. Review the generated diff.

Wire the selectively linked [child runtime](../crates/junban-plugin-host/src/runtime.rs) and the [parent callback](../crates/junban-server/src/plugin_callbacks.rs). The parent must check the live grant, scope and invocation before any read or effect. Exercise a signed guest with a grant, without one and after revocation; check that a rejected call leaves data unchanged. Update [author guidance](plugin-authoring-for-ai.md) and the operator’s permission presentation, not just the happy-path guest.

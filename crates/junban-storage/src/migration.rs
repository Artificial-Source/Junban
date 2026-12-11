//! Forward SQLite schema migrations for a single profile connection.

use std::{
    fs, io,
    path::{Path, PathBuf},
};

use jiff::{Timestamp, civil::Date};
use junban_app::{
    AffectedIds, CommittedEvent, CommittedMutation, EventType, ResourceRef, ResourceSnapshot,
    ResyncScope, TaskPatch,
};
use junban_domain::{
    OperationId, TagId, Task, TaskDraft, TaskId, TaskStatus, TaskTitle, UncompleteOutcome,
    format_reminder_timestamp,
};
use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior,
    backup::{Backup, StepResult},
    params,
};
use serde::Deserialize;

use crate::{
    ops_types::{Inverse, PostImage},
    task_ops::Req,
};

/// Highest schema version applied by this crate.
pub(crate) const CURRENT_SCHEMA_VERSION: i64 = 7;

/// Directory (under the profile) holding verified pre-migration snapshots.
const PRE_MIGRATION_BACKUP_DIR: &str = "backups/pre-migration";
/// Filename prefixes for verified snapshots taken before irreversible schema changes.
const PRE_V2_BACKUP_PREFIX: &str = "pre-v2-";
const PRE_V7_BACKUP_PREFIX: &str = "pre-v7-";
const PRE_MIGRATION_BACKUP_SUFFIX: &str = ".sqlite3";
#[cfg(test)]
const PRE_V2_BACKUP_SUFFIX: &str = PRE_MIGRATION_BACKUP_SUFFIX;
/// Keep a bounded set of each verified pre-migration snapshot kind.
const PRE_MIGRATION_BACKUP_RETAIN: usize = 3;

// Preserve the exact SQL text emitted by schema v1; canonical v6 profiles contain it.
const MIGRATIONS_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
        );";

const APP_STATE_SCHEMA: &str = "CREATE TABLE app_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    global_revision INTEGER NOT NULL CHECK (global_revision >= 0)
);";
// Exact schema v1 SQL from 9a5e192. SQLite retained the indentation in sqlite_schema,
// including after v5 added its column. All other original v1 tables are rebuilt.
const ORIGINAL_APP_STATE_SCHEMA: &str = "CREATE TABLE app_state (
                singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                global_revision INTEGER NOT NULL CHECK (global_revision >= 0)
            );";
const ADD_EVENT_EPOCH: &str =
    "ALTER TABLE app_state ADD COLUMN event_epoch TEXT NOT NULL DEFAULT '';";

const V1_SCHEMA: &str = "
INSERT INTO app_state(singleton, global_revision) VALUES (1, 0);
CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    due_date TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'completed')),
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0)
);
CREATE TABLE operation_receipts (
    operation_id TEXT PRIMARY KEY,
    request_json TEXT NOT NULL,
    response_json TEXT NOT NULL
);
CREATE TABLE activity (
    id INTEGER PRIMARY KEY,
    revision INTEGER NOT NULL UNIQUE,
    operation_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    task_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE events (
    revision INTEGER PRIMARY KEY,
    event_type TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    task_json TEXT,
    occurred_at TEXT NOT NULL
);
";

/// Apply all pending forward migrations.
///
/// Existing profiles receive a verified private online snapshot before any write,
/// including repairs of previously migrated profiles. Callers hold the owner lock.
pub(crate) fn migrate(connection: &mut Connection, profile_dir: &Path) -> rusqlite::Result<()> {
    migrate_for_owner(connection, profile_dir, false)
}

/// Only a profile initialized by a desktop owner receives desktop defaults.
pub(crate) fn migrate_for_owner(
    connection: &mut Connection,
    profile_dir: &Path,
    desktop: bool,
) -> rusqlite::Result<()> {
    let starting_version = starting_version(connection)?;
    if starting_version > CURRENT_SCHEMA_VERSION {
        return Err(unsupported_schema(starting_version));
    }

    // The only v7 in-place changes are strictly identified receipt conversions:
    // schema v1 receipts and Quick Capture's tuple tag receipts. Unrelated
    // current-schema defects are not repaired on open.
    if starting_version == CURRENT_SCHEMA_VERSION {
        assert_v7_authority(connection)?;
        assert_integrity_clean(connection)?;
        assert_foreign_keys_clean(connection)?;
        if !has_original_v1_receipts(connection)? && !has_legacy_capture_tag_receipts(connection)? {
            let _ = prune_pre_migration_backups(profile_dir, PRE_V7_BACKUP_PREFIX, None);
            return Ok(());
        }
    }

    let prefix = match starting_version {
        0 => None,
        1 => Some("pre-v1-"),
        2 => Some(PRE_V2_BACKUP_PREFIX),
        3 => Some("pre-v3-"),
        4 => Some("pre-v4-"),
        5 => Some("pre-v5-"),
        6 => Some(PRE_V7_BACKUP_PREFIX),
        7 => Some("pre-receipts-v7-"),
        _ => return Err(migration_err("profile schema version is invalid")),
    };
    let original = prefix
        .map(|prefix| {
            create_verified_pre_migration_backup(connection, profile_dir, starting_version, prefix)
        })
        .transpose()?;

    let upgrade = (|| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if starting_version == 0 {
            transaction.execute_batch(MIGRATIONS_SCHEMA)?;
        } else if starting_version < CURRENT_SCHEMA_VERSION {
            normalize_original_app_state(&transaction, starting_version)?;
        }
        for next in (starting_version + 1)..=CURRENT_SCHEMA_VERSION {
            match next {
                1 => apply_v1(&transaction)?,
                2 => apply_v2(&transaction)?,
                3 => apply_v3(&transaction)?,
                4 => apply_v4(&transaction)?,
                5 => apply_v5(&transaction, starting_version == 0, desktop)?,
                6 => apply_v6(&transaction)?,
                7 => {
                    if (3..=6).contains(&starting_version) {
                        normalize_reminder_timestamp_text(&transaction)?;
                    }
                    if starting_version == 6 {
                        ensure_v6_ai_runtime_indexes(&transaction)?;
                        repair_current_v6_ai_response_authority(&transaction)?;
                    }
                    apply_v7(&transaction)?;
                }
                _ => unreachable!("migration version was already checked"),
            }
            record_version(&transaction, next)?;
        }
        assert_v7_authority(&transaction)?;
        if starting_version != 0 {
            upgrade_original_v1_receipts(&transaction)?;
            repair_legacy_capture_tag_receipts(&transaction)?;
        }
        assert_foreign_keys_clean(&transaction)?;
        assert_integrity_clean(&transaction)?;
        #[cfg(test)]
        fail_before_v7_commit_if_injected(profile_dir)?;
        transaction.commit()
    })();
    if let Err(error) = upgrade {
        // Preserve the first original and the newly verified copy named in the error.
        if let (Some(prefix), Some(path)) = (prefix, original.as_deref()) {
            let _ = prune_pre_migration_backups(profile_dir, prefix, Some(path));
        }
        return Err(match original {
            Some(path) => migration_err(format!(
                "profile migration failed; original retained at '{}': {error}",
                path.display()
            )),
            None => error,
        });
    }

    // Pruning must not be reported as a failed migration after committing. Defer
    // pruning pre-v7 snapshots to the next successful v7 open as before.
    if let Some(prefix) = prefix.filter(|prefix| *prefix != PRE_V7_BACKUP_PREFIX) {
        let _ = prune_pre_migration_backups(profile_dir, prefix, None);
    }
    #[cfg(test)]
    let _ = post_v7_commit_diagnostics();
    Ok(())
}

fn normalize_original_app_state(tx: &Transaction<'_>, version: i64) -> rusqlite::Result<()> {
    let read_sql = |connection: &Connection| {
        connection.query_row(
            "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'app_state'",
            [],
            |row| row.get::<_, String>(0),
        )
    };
    let actual = read_sql(tx)?;
    if !actual.starts_with("CREATE TABLE app_state (\n                singleton") {
        return Ok(());
    }
    let has_epoch = version >= 5;
    let original = Connection::open_in_memory()?;
    original.execute_batch(ORIGINAL_APP_STATE_SCHEMA)?;
    if has_epoch {
        original.execute_batch(ADD_EVENT_EPOCH)?;
    }
    if actual != read_sql(&original)? {
        return Ok(()); // The exact final schema check will reject an unknown layout.
    }
    let has_attached_objects: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE tbl_name = 'app_state'
                       AND type IN ('index', 'trigger'))",
        [],
        |row| row.get(0),
    )?;
    if has_attached_objects {
        return Err(migration_err(
            "unexpected objects attached to schema v1 app_state",
        ));
    }

    let revision: i64 = tx.query_row(
        "SELECT global_revision FROM app_state WHERE singleton = 1",
        [],
        |row| row.get(0),
    )?;
    let epoch: Option<String> = if has_epoch {
        Some(tx.query_row(
            "SELECT event_epoch FROM app_state WHERE singleton = 1",
            [],
            |row| row.get(0),
        )?)
    } else {
        None
    };
    tx.execute_batch("DROP TABLE app_state;")?;
    tx.execute_batch(APP_STATE_SCHEMA)?;
    if let Some(epoch) = epoch {
        tx.execute_batch(ADD_EVENT_EPOCH)?;
        tx.execute(
            "INSERT INTO app_state(singleton, global_revision, event_epoch) VALUES (1, ?1, ?2)",
            params![revision, epoch],
        )?;
    } else {
        tx.execute("INSERT INTO app_state VALUES (1, ?1)", [revision])?;
    }
    Ok(())
}

fn ensure_v6_ai_runtime_indexes(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_ai_run_state_state ON ai_run_state(state, run_id);",
    )
}

/// Apply the idempotent current-v6 AI response-authority correction.
///
/// This is deliberately limited to the known indexes and invalidation table added
/// in-place during schema v6. Conflicting objects fail here or during canonical
/// schema validation rather than being replaced.
fn repair_current_v6_ai_response_authority(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute_batch(
        r#"
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_messages_daily_briefing_active
    ON ai_messages(json_extract(content_json, '$.briefing_date'))
    WHERE role = 'assistant'
      AND status IN ('streaming', 'completed')
      AND json_type(content_json, '$.briefing_date') = 'text';
CREATE INDEX IF NOT EXISTS idx_ai_messages_briefing_date
    ON ai_messages(json_extract(content_json, '$.briefing_date'), status, id)
    WHERE role = 'assistant'
      AND json_type(content_json, '$.briefing_date') = 'text';
CREATE TABLE IF NOT EXISTS ai_response_invalidations (
    run_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    invalidating_operation_id TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_response_invalidations_session
    ON ai_response_invalidations(session_id, run_id);
CREATE INDEX IF NOT EXISTS idx_ai_response_invalidations_expiry
    ON ai_response_invalidations(expires_at, run_id);
"#,
    )
}

/// Rewrite reminder comparison columns to fixed nine-fractional-digit UTC text.
fn normalize_reminder_timestamp_text(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    // tasks.remind_at is a reminder comparison column (intent / protect-from-compact key).
    let mut task_rows = Vec::new();
    {
        let mut statement =
            tx.prepare("SELECT id, remind_at FROM tasks WHERE remind_at IS NOT NULL")?;
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            task_rows.push(row?);
        }
    }
    for (id, raw) in task_rows {
        if let Some(canonical) = canonicalize_reminder_ts(&raw) {
            tx.execute(
                "UPDATE tasks SET remind_at = ?1 WHERE id = ?2 AND remind_at = ?3",
                rusqlite::params![canonical, id, raw],
            )?;
        }
    }

    // Occurrence rows: PK remind_at may change string form for the same instant.
    let mut occurrence_rows = Vec::new();
    {
        let mut statement = tx.prepare(
            "SELECT task_id, remind_at, claim_expires_at, next_attempt_at, created_at, updated_at
             FROM reminder_occurrences",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?;
        for row in rows {
            occurrence_rows.push(row?);
        }
    }
    for (task_id, remind_at, claim_expires_at, next_attempt_at, created_at, updated_at) in
        occurrence_rows
    {
        let new_remind_at =
            canonicalize_reminder_ts(&remind_at).unwrap_or_else(|| remind_at.clone());
        let new_claim_expires = claim_expires_at
            .as_deref()
            .and_then(canonicalize_reminder_ts)
            .or(claim_expires_at.clone());
        let new_next_attempt = next_attempt_at
            .as_deref()
            .and_then(canonicalize_reminder_ts)
            .or(next_attempt_at.clone());
        let new_created =
            canonicalize_reminder_ts(&created_at).unwrap_or_else(|| created_at.clone());
        let new_updated =
            canonicalize_reminder_ts(&updated_at).unwrap_or_else(|| updated_at.clone());
        if new_remind_at == remind_at
            && new_claim_expires == claim_expires_at
            && new_next_attempt == next_attempt_at
            && new_created == created_at
            && new_updated == updated_at
        {
            continue;
        }
        // UPDATE may change the composite PK string; no-op when already canonical.
        tx.execute(
            "UPDATE reminder_occurrences
             SET remind_at = ?1,
                 claim_expires_at = ?2,
                 next_attempt_at = ?3,
                 created_at = ?4,
                 updated_at = ?5
             WHERE task_id = ?6 AND remind_at = ?7",
            rusqlite::params![
                new_remind_at,
                new_claim_expires,
                new_next_attempt,
                new_created,
                new_updated,
                task_id,
                remind_at,
            ],
        )?;
    }

    let mut lease_rows = Vec::new();
    {
        let mut statement =
            tx.prepare("SELECT singleton, expires_at, updated_at FROM reminder_delivery_lease")?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            lease_rows.push(row?);
        }
    }
    for (singleton, expires_at, updated_at) in lease_rows {
        let new_expires =
            canonicalize_reminder_ts(&expires_at).unwrap_or_else(|| expires_at.clone());
        let new_updated =
            canonicalize_reminder_ts(&updated_at).unwrap_or_else(|| updated_at.clone());
        if new_expires == expires_at && new_updated == updated_at {
            continue;
        }
        tx.execute(
            "UPDATE reminder_delivery_lease
             SET expires_at = ?1, updated_at = ?2
             WHERE singleton = ?3",
            rusqlite::params![new_expires, new_updated, singleton],
        )?;
    }

    Ok(())
}

fn canonicalize_reminder_ts(raw: &str) -> Option<String> {
    let parsed = raw.parse::<Timestamp>().ok()?;
    let canonical = format_reminder_timestamp(parsed);
    if canonical == raw {
        None
    } else {
        Some(canonical)
    }
}

fn unsupported_schema(version: i64) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error {
            code: rusqlite::ErrorCode::Unknown,
            extended_code: 1,
        },
        Some(format!(
            "profile schema version {version} is newer than supported version {CURRENT_SCHEMA_VERSION}"
        )),
    )
}

fn starting_version(connection: &Connection) -> rusqlite::Result<i64> {
    let has_history: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema
                       WHERE type = 'table' AND name = 'schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    let version = if has_history {
        current_version(connection)?
    } else {
        0
    };
    if version == 0 {
        let nonempty: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema
                           WHERE name != 'schema_migrations' OR type != 'table')",
            [],
            |row| row.get(0),
        )?;
        if nonempty {
            return Err(migration_err(
                "nonempty profile has no Junban schema version",
            ));
        }
    }
    Ok(version)
}

fn current_version(connection: &Connection) -> rusqlite::Result<i64> {
    connection.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )
}

fn record_version(transaction: &Transaction<'_>, version: i64) -> rusqlite::Result<()> {
    transaction.execute(
        "INSERT INTO schema_migrations(version, applied_at) VALUES (?1, ?2)",
        rusqlite::params![version, Timestamp::now().to_string()],
    )?;
    Ok(())
}

fn apply_v1(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    transaction.execute_batch(APP_STATE_SCHEMA)?;
    transaction.execute_batch(V1_SCHEMA)
}

/// Rebuild tasks and add the full Phase 2 organization graph inside one transaction.
fn apply_v2(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    // Catalog tables first so rebuilt tasks can reference them with FKs enabled.
    transaction.execute_batch(
        "
CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT,
    parent_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
    favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    view_style TEXT NOT NULL DEFAULT 'list'
        CHECK (view_style IN ('list', 'board', 'calendar')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (parent_id IS NULL OR parent_id != id)
);
CREATE INDEX idx_projects_parent ON projects(parent_id);
CREATE INDEX idx_projects_sort ON projects(sort_order, id);

CREATE TABLE sections (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    collapsed INTEGER NOT NULL DEFAULT 0 CHECK (collapsed IN (0, 1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_sections_project_sort ON sections(project_id, sort_order, id);

CREATE TABLE tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_normalized TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
",
    )?;

    // SQLite cannot widen the status CHECK in place; rebuild the table.
    transaction.execute_batch(
        "
CREATE TABLE tasks_new (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    due_time TEXT,
    due_timezone TEXT,
    deadline TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'cancelled')),
    priority INTEGER CHECK (priority IS NULL OR (priority BETWEEN 1 AND 4)),
    dread INTEGER CHECK (dread IS NULL OR (dread BETWEEN 0 AND 5)),
    estimated_minutes INTEGER CHECK (
        estimated_minutes IS NULL OR estimated_minutes > 0
    ),
    actual_minutes INTEGER CHECK (
        actual_minutes IS NULL OR actual_minutes >= 0
    ),
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    section_id TEXT REFERENCES sections(id) ON DELETE SET NULL,
    parent_id TEXT REFERENCES tasks_new(id) ON DELETE SET NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    recurrence_rule TEXT,
    someday INTEGER NOT NULL DEFAULT 0 CHECK (someday IN (0, 1)),
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    CHECK (
        (status = 'completed' AND completed_at IS NOT NULL)
        OR (status != 'completed' AND completed_at IS NULL)
    ),
    CHECK (
        (due_time IS NULL AND due_timezone IS NULL)
        OR (
            due_time IS NOT NULL
            AND due_timezone IS NOT NULL
            AND due_date IS NOT NULL
        )
    ),
    CHECK (parent_id IS NULL OR parent_id != id)
);

INSERT INTO tasks_new (
    id, title, description, due_date, due_time, due_timezone, deadline,
    status, priority, dread, estimated_minutes, actual_minutes,
    project_id, section_id, parent_id, sort_order, recurrence_rule, someday,
    completed_at, created_at, updated_at, revision
)
SELECT
    id, title, '', due_date, NULL, NULL, NULL,
    status, NULL, NULL, NULL, NULL,
    NULL, NULL, NULL, 0, NULL, 0,
    completed_at, created_at, updated_at, revision
FROM tasks;

DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;

CREATE INDEX idx_tasks_project_sort ON tasks(project_id, sort_order, id);
CREATE INDEX idx_tasks_section_sort ON tasks(section_id, sort_order, id);
CREATE INDEX idx_tasks_parent_sort ON tasks(parent_id, sort_order, id);
CREATE INDEX idx_tasks_status ON tasks(status);
CREATE INDEX idx_tasks_due_date ON tasks(due_date);
CREATE INDEX idx_tasks_created ON tasks(created_at, id);
",
    )?;

    transaction.execute_batch(
        "
CREATE TABLE task_tags (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, tag_id)
);
CREATE INDEX idx_task_tags_tag ON task_tags(tag_id);

CREATE TABLE templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    priority INTEGER CHECK (priority IS NULL OR (priority BETWEEN 1 AND 4)),
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    recurrence_rule TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_templates_sort ON templates(sort_order, id);

CREATE TABLE template_tags (
    template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (template_id, tag_id)
);
CREATE INDEX idx_template_tags_tag ON template_tags(tag_id);

CREATE TABLE comments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_comments_task ON comments(task_id, created_at, id);

CREATE TABLE task_relations (
    from_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    to_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('blocks')),
    PRIMARY KEY (from_task_id, to_task_id, kind),
    CHECK (from_task_id != to_task_id)
);
CREATE INDEX idx_task_relations_to ON task_relations(to_task_id);

CREATE TABLE saved_filters (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    query TEXT NOT NULL,
    color TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_saved_filters_sort ON saved_filters(sort_order, id);

-- Field-level history retains task_id after the task row is deleted (no FK).
CREATE TABLE task_activity (
    revision INTEGER NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence >= 0),
    operation_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN (
        'created', 'updated', 'completed', 'uncompleted', 'cancelled',
        'reopened', 'deleted', 'restored'
    )),
    field TEXT,
    old_value TEXT,
    new_value TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (revision, sequence)
);
CREATE INDEX idx_task_activity_task ON task_activity(task_id, revision, sequence);

INSERT INTO task_activity(
    revision, sequence, operation_id, task_id, action, field,
    old_value, new_value, created_at
)
SELECT
    revision,
    0,
    operation_id,
    task_id,
    CASE kind
        WHEN 'task.created' THEN 'created'
        WHEN 'task.replaced' THEN 'updated'
        WHEN 'task.completed' THEN 'completed'
        WHEN 'task.uncompleted' THEN 'uncompleted'
        WHEN 'task.deleted' THEN 'deleted'
    END,
    NULL,
    NULL,
    NULL,
    created_at
FROM activity;

CREATE TABLE activity_v2 (
    revision INTEGER PRIMARY KEY CHECK (revision > 0),
    operation_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    subject_type TEXT,
    subject_id TEXT,
    created_at TEXT NOT NULL,
    CHECK (
        (subject_type IS NULL AND subject_id IS NULL)
        OR (subject_type IS NOT NULL AND subject_id IS NOT NULL)
    )
);
INSERT INTO activity_v2(
    revision, operation_id, kind, subject_type, subject_id, created_at
)
SELECT revision, operation_id, kind, 'task', task_id, created_at
FROM activity;
DROP TABLE activity;
ALTER TABLE activity_v2 RENAME TO activity;
",
    )?;

    migrate_events_to_envelope(transaction)?;

    // v1 receipts have no expiry or undo authority. Their exact request and response
    // shape is upgraded once all pending DDL has been applied.
    transaction.execute_batch(
        "
CREATE TABLE operation_receipts_new (
    operation_id TEXT PRIMARY KEY,
    request_json TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at TEXT,
    expires_at TEXT,
    CHECK (
        (created_at IS NULL AND expires_at IS NULL)
        OR (created_at IS NOT NULL AND expires_at IS NOT NULL)
    )
);
INSERT INTO operation_receipts_new(
    operation_id, request_json, response_json, created_at, expires_at
)
SELECT operation_id, request_json, response_json, NULL, NULL
FROM operation_receipts;
DROP TABLE operation_receipts;
ALTER TABLE operation_receipts_new RENAME TO operation_receipts;
CREATE INDEX idx_operation_receipts_expires ON operation_receipts(expires_at);

-- Durable undo authority keyed by the source mutation receipt. Optional:
-- existing v1 receipts have no undo row.
CREATE TABLE operation_undo (
    source_operation_id TEXT PRIMARY KEY
        REFERENCES operation_receipts(operation_id) ON DELETE CASCADE,
    source_revision INTEGER NOT NULL CHECK (source_revision > 0),
    inverse_json TEXT NOT NULL,
    post_image_json TEXT NOT NULL,
    undone_by_operation_id TEXT UNIQUE
        REFERENCES operation_receipts(operation_id) ON DELETE RESTRICT,
    undone_at TEXT,
    CHECK (
        (undone_by_operation_id IS NULL AND undone_at IS NULL)
        OR (undone_by_operation_id IS NOT NULL AND undone_at IS NOT NULL)
    )
);
CREATE INDEX idx_operation_undo_revision ON operation_undo(source_revision);
",
    )?;

    Ok(())
}

// Schema v1 generated these keys in this order; later receipt writers always have TTL.
const ORIGINAL_V1_REQUEST_PREFIX: &str = r#"{"action":"#;

fn has_original_v1_receipts(connection: &Connection) -> rusqlite::Result<bool> {
    connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM operation_receipts
                       WHERE expires_at IS NULL AND substr(request_json, 1, length(?1)) = ?1)",
        [ORIGINAL_V1_REQUEST_PREFIX],
        |row| row.get(0),
    )
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum OriginalV1Request {
    Create {
        title: String,
        due_date: Option<Date>,
    },
    Replace {
        task_id: TaskId,
        title: String,
        due_date: Option<Date>,
    },
    Complete {
        task_id: TaskId,
    },
    Uncomplete {
        task_id: TaskId,
    },
    Delete {
        task_id: TaskId,
    },
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum OriginalV1Kind {
    Created,
    Replaced,
    Completed,
    Uncompleted,
    Deleted,
}

impl OriginalV1Kind {
    fn event_type(self) -> &'static str {
        match self {
            Self::Created => EventType::TASK_CREATED,
            Self::Replaced => "task.replaced",
            Self::Completed => EventType::TASK_COMPLETED,
            Self::Uncompleted => EventType::TASK_UNCOMPLETED,
            Self::Deleted => EventType::TASK_DELETED,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OriginalV1Response {
    task: Option<OriginalV1Task>,
    event: OriginalV1Event,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OriginalV1Event {
    revision: u64,
    operation_id: OperationId,
    kind: OriginalV1Kind,
    task_id: TaskId,
    task: Option<OriginalV1Task>,
    occurred_at: Timestamp,
}

#[derive(Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
struct OriginalV1Task {
    id: TaskId,
    title: String,
    due_date: Option<Date>,
    status: TaskStatus,
    completed_at: Option<Timestamp>,
    created_at: Timestamp,
    updated_at: Timestamp,
    revision: u64,
}

fn upgrade_original_v1_receipts(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    // Keep only one receipt's JSON in memory and advance on its stable rowid before
    // rewriting it. Never invent undo authority for a schema v1 mutation.
    let mut next = tx.prepare(
        "SELECT rowid, operation_id, request_json, response_json FROM operation_receipts
         WHERE rowid > ?1 AND expires_at IS NULL AND substr(request_json, 1, length(?2)) = ?2
         ORDER BY rowid LIMIT 1",
    )?;
    let mut after = i64::MIN;
    while let Some((rowid, id, request, response)) = next
        .query_row(params![after, ORIGINAL_V1_REQUEST_PREFIX], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .optional()?
    {
        upgrade_original_v1_receipt(tx, &id, &request, &response)?;
        after = rowid;
    }
    Ok(())
}

// Quick Capture once stored each tag it created under this tuple instead of a request object.
const LEGACY_CAPTURE_TAG_REQUEST_PREFIX: &str = r#"["capture_tag","#;

fn has_legacy_capture_tag_receipts(connection: &Connection) -> rusqlite::Result<bool> {
    Ok(next_legacy_capture_tag_receipt(connection, i64::MIN)?.is_some())
}

/// Rewrite each tuple tag receipt to the request object Quick Capture now writes. Any
/// other row stays untouched, so backup validation still rejects and reports it.
fn repair_legacy_capture_tag_receipts(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    let mut after = i64::MIN;
    while let Some((rowid, request)) = next_legacy_capture_tag_receipt(tx, after)? {
        tx.execute(
            "UPDATE operation_receipts SET request_json = ?1 WHERE rowid = ?2",
            params![request, rowid],
        )?;
        after = rowid;
    }
    Ok(())
}

/// The next row after `after` that Quick Capture's old writer produced, with its repaired
/// request. Only one receipt's JSON is held at a time.
fn next_legacy_capture_tag_receipt(
    connection: &Connection,
    mut after: i64,
) -> rusqlite::Result<Option<(i64, String)>> {
    let mut next = connection.prepare(
        "SELECT rowid, operation_id, request_json, response_json FROM operation_receipts
         WHERE rowid > ?1 AND expires_at IS NOT NULL AND substr(request_json, 1, length(?2)) = ?2
         ORDER BY rowid LIMIT 1",
    )?;
    while let Some((rowid, id, request, response)) = next
        .query_row(params![after, LEGACY_CAPTURE_TAG_REQUEST_PREFIX], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .optional()?
    {
        if let Some(repaired) = repaired_capture_tag_request(&id, &request, &response) {
            return Ok(Some((rowid, repaired)));
        }
        after = rowid;
    }
    Ok(None)
}

/// Accept only the exact bytes the old writer produced for the tag its receipt created.
fn repaired_capture_tag_request(id: &str, request: &str, response: &str) -> Option<String> {
    let (label, capture_operation_id, tag_id): (String, OperationId, TagId) =
        serde_json::from_str(request).ok()?;
    let event = serde_json::from_str::<CommittedMutation>(response)
        .ok()?
        .event;
    let operation_id = OperationId::parse(id).ok()?;
    let exact = label == "capture_tag"
        && serde_json::to_string(&(label.as_str(), capture_operation_id, tag_id)).ok()? == request
        && event.operation_id == operation_id
        && capture_operation_id != operation_id
        && event.event_type.as_str() == EventType::TAG_CREATED
        && event.primary == Some(ResourceRef::tag(tag_id));
    if !exact {
        return None;
    }
    serde_json::to_string(&Req::CaptureTag {
        capture_operation_id,
        tag_id,
    })
    .ok()
}

fn upgrade_original_v1_receipt(
    tx: &Transaction<'_>,
    id: &str,
    request: &str,
    response: &str,
) -> rusqlite::Result<()> {
    use OriginalV1Kind::{Completed, Created, Deleted, Replaced, Uncompleted};
    let OriginalV1Response { task, event: old } = serde_json::from_str(response)
        .map_err(|_| migration_err("invalid schema v1 receipt response"))?;
    if task != old.task
        || old.operation_id.to_string() != id
        || matches!(old.kind, Deleted) != task.is_none()
    {
        return Err(migration_err(
            "schema v1 receipt response identity disagrees",
        ));
    }
    let schema_revision = i64::try_from(old.revision)
        .map_err(|_| migration_err("schema v1 receipt revision is invalid"))?;
    let original_type = old.kind.event_type();
    let occurred_at = old.occurred_at.to_string();
    let task_id = old.task_id.to_string();
    let summary_matches: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM activity
                       WHERE revision = ?1 AND operation_id = ?2 AND kind = ?3
                         AND subject_type = 'task' AND subject_id = ?4 AND created_at = ?5
                         AND revision <= (SELECT global_revision FROM app_state WHERE singleton = 1))",
        params![schema_revision, id, original_type, task_id, occurred_at],
        |row| row.get(0),
    )?;
    if !summary_matches || schema_revision <= 0 {
        return Err(migration_err("schema v1 receipt disagrees with activity"));
    }
    let request: OriginalV1Request = serde_json::from_str(request)
        .map_err(|_| migration_err("invalid schema v1 receipt request"))?;
    let matches_snapshot = |title: &str, due_date| {
        task.as_ref()
            .is_some_and(|task| task.title == title && task.due_date == due_date)
    };
    let request_json = match (old.kind, request) {
        (Created, OriginalV1Request::Create { title, due_date })
            if matches_snapshot(&title, due_date) =>
        {
            let mut draft = TaskDraft::new(TaskTitle::new(title).map_err(invalid_v1_title)?);
            draft.due_date = due_date;
            serde_json::to_string(&Req::CreateTask { draft: &draft })
        }
        (
            Replaced,
            OriginalV1Request::Replace {
                task_id: target,
                title,
                due_date,
            },
        ) if target == old.task_id && matches_snapshot(&title, due_date) => {
            let patch = TaskPatch {
                title: Some(TaskTitle::new(title).map_err(invalid_v1_title)?),
                due_date: Some(due_date),
                ..TaskPatch::default()
            };
            serde_json::to_string(&Req::PatchTask {
                task_id,
                patch: &patch,
            })
        }
        (Completed, OriginalV1Request::Complete { task_id: target }) if target == old.task_id => {
            serde_json::to_string(&Req::CompleteTask { task_id })
        }
        (Uncompleted, OriginalV1Request::Uncomplete { task_id: target })
            if target == old.task_id =>
        {
            serde_json::to_string(&Req::UncompleteTask { task_id })
        }
        (Deleted, OriginalV1Request::Delete { task_id: target }) if target == old.task_id => {
            serde_json::to_string(&Req::DeleteTask { task_id })
        }
        _ => {
            return Err(migration_err(
                "schema v1 request disagrees with its response",
            ));
        }
    }
    .map_err(json_to_sqlite)?;

    let snapshot = task
        .map(|task| {
            if task.id != old.task_id
                || task.revision != old.revision
                || task.updated_at != old.occurred_at
                || task.status == TaskStatus::Cancelled
                || (task.status == TaskStatus::Completed) != task.completed_at.is_some()
                || (matches!(old.kind, Created | Uncompleted) && task.status != TaskStatus::Pending)
                || (matches!(old.kind, Completed) && task.completed_at != Some(old.occurred_at))
            {
                return Err(migration_err(
                    "schema v1 receipt task disagrees with its event",
                ));
            }
            let mut current = Task::new(
                task.id,
                TaskTitle::new(task.title).map_err(invalid_v1_title)?,
                task.due_date,
                task.created_at,
                task.revision,
            );
            current.updated_at = task.updated_at;
            current.status = task.status;
            current.completed_at = task.completed_at;
            Ok(ResourceSnapshot::task(current))
        })
        .transpose()?;
    let mut event = CommittedEvent {
        revision: old.revision,
        operation_id: old.operation_id,
        event_type: EventType::new(original_type),
        occurred_at: old.occurred_at,
        primary: Some(ResourceRef::task(old.task_id)),
        snapshot,
        affected: AffectedIds {
            task_ids: vec![old.task_id],
            ..AffectedIds::default()
        },
        resync: ResyncScope::NONE,
    };
    let retained = tx
        .query_row(
            "SELECT event_type, operation_id, occurred_at, event_json FROM events WHERE revision = ?1",
            [schema_revision],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?;
    if let Some((event_type, operation, at, json)) = &retained {
        let persisted: CommittedEvent = serde_json::from_str(json)
            .map_err(|_| migration_err("invalid retained schema v1 event"))?;
        if event_type != original_type
            || operation != id
            || at != &occurred_at
            || persisted != event
        {
            return Err(migration_err(
                "schema v1 receipt disagrees with its retained event",
            ));
        }
    }

    if matches!(old.kind, Replaced) {
        event.event_type = EventType::new(EventType::TASK_UPDATED);
        tx.execute(
            "UPDATE activity SET kind = ?1 WHERE revision = ?2",
            params![event.event_type.as_str(), schema_revision],
        )?;
    } else if matches!(old.kind, Deleted) {
        event.resync = ResyncScope::TASKS;
    }
    if retained.is_some() {
        let json = serde_json::to_string(&event).map_err(json_to_sqlite)?;
        tx.execute(
            "UPDATE events SET event_type = ?1, event_json = ?2 WHERE revision = ?3",
            params![event.event_type.as_str(), json, schema_revision],
        )?;
    }
    let response_json = serde_json::to_string(&CommittedMutation {
        event,
        uncomplete_outcome: matches!(old.kind, Uncompleted)
            .then_some(UncompleteOutcome::SourceOnly),
        newly_committed: false,
    })
    .map_err(json_to_sqlite)?;
    tx.execute(
        "UPDATE operation_receipts SET request_json = ?1, response_json = ?2 WHERE operation_id = ?3",
        params![request_json, response_json, id],
    )?;
    Ok(())
}

fn invalid_v1_title(_: junban_domain::ValidationError) -> rusqlite::Error {
    migration_err("schema v1 receipt task title is invalid")
}

fn json_to_sqlite(error: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(error))
}

/// Rebuild `events` into one typed JSON envelope per revision.
fn migrate_events_to_envelope(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    transaction.execute_batch(
        "CREATE TABLE events_new (
            revision INTEGER PRIMARY KEY CHECK (revision > 0),
            event_type TEXT NOT NULL,
            operation_id TEXT NOT NULL,
            event_json TEXT NOT NULL,
            occurred_at TEXT NOT NULL
        );",
    )?;

    {
        let mut statement = transaction.prepare(
            "SELECT revision, event_type, operation_id, task_id, task_json, occurred_at
             FROM events ORDER BY revision",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?;

        for row in rows {
            let (revision, event_type, operation_id, task_id, task_json, occurred_at) = row?;
            let snapshot = match task_json.as_deref() {
                Some(raw) if !raw.is_empty() => {
                    let task_value: serde_json::Value =
                        serde_json::from_str(raw).map_err(|error| {
                            rusqlite::Error::ToSqlConversionFailure(Box::new(error))
                        })?;
                    Some(serde_json::json!({
                        "resource_type": "task",
                        "task": task_value,
                    }))
                }
                _ => None,
            };
            let envelope = serde_json::json!({
                "revision": revision,
                "operation_id": operation_id.as_str(),
                "event_type": event_type.as_str(),
                "occurred_at": occurred_at.as_str(),
                "primary": {
                    "resource_type": "task",
                    "id": task_id.as_str(),
                },
                "snapshot": snapshot,
                "affected": {
                    "task_ids": [task_id.as_str()],
                },
                "resync": {
                    "tasks": false,
                    "catalog": false,
                },
            });
            let event_json = serde_json::to_string(&envelope)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
            transaction.execute(
                "INSERT INTO events_new(
                    revision, event_type, operation_id, event_json, occurred_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![
                    revision,
                    event_type.as_str(),
                    operation_id.as_str(),
                    event_json,
                    occurred_at.as_str()
                ],
            )?;
        }
    }

    transaction.execute_batch(
        "DROP TABLE events;
         ALTER TABLE events_new RENAME TO events;",
    )?;
    Ok(())
}

/// Additive Phase 3 temporal/planning tables and task columns.
fn apply_v3(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    // Extend tasks in place. New columns are nullable so existing rows stay valid.
    transaction.execute_batch(
        "
ALTER TABLE tasks ADD COLUMN remind_at TEXT;
ALTER TABLE tasks ADD COLUMN recurrence_anchor_day INTEGER
    CHECK (
        recurrence_anchor_day IS NULL
        OR (recurrence_anchor_day BETWEEN 1 AND 31)
    );
ALTER TABLE tasks ADD COLUMN recurrence_source_id TEXT
    REFERENCES tasks(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN completion_operation_id TEXT;

-- One generated child per completed source occurrence (unique lineage ownership).
CREATE UNIQUE INDEX idx_tasks_recurrence_lineage
    ON tasks(recurrence_source_id)
    WHERE recurrence_source_id IS NOT NULL;
CREATE INDEX idx_tasks_remind_at
    ON tasks(remind_at)
    WHERE remind_at IS NOT NULL;
CREATE INDEX idx_tasks_completion_operation
    ON tasks(completion_operation_id)
    WHERE completion_operation_id IS NOT NULL;
",
    )?;

    transaction.execute_batch(
        "
-- Allowlisted Phase 3 temporal settings only. Full settings UI lands in Phase 4.
CREATE TABLE app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (key IN (
        'notification_channels',
        'reminder_defaults',
        'capacity',
        'work_hours',
        'week_start',
        'nudge_rules'
    ))
);

CREATE TABLE reminder_occurrences (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    remind_at TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN (
        'pending', 'claimed', 'delivered', 'failed', 'cancelled'
    )),
    claim_term TEXT,
    claim_expires_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TEXT,
    terminal_channel TEXT CHECK (
        terminal_channel IS NULL OR terminal_channel IN (
            'in_app', 'web_notification', 'sound', 'native'
        )
    ),
    terminal_error_code TEXT CHECK (
        terminal_error_code IS NULL OR terminal_error_code IN (
            'permission_denied',
            'temporarily_unavailable',
            'channel_failed',
            'owner_lost'
        )
    ),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (task_id, remind_at)
);
CREATE INDEX idx_reminder_occurrences_due
    ON reminder_occurrences(state, remind_at);
CREATE INDEX idx_reminder_occurrences_claim
    ON reminder_occurrences(state, claim_expires_at);

-- At most one global delivery-owner row; application upserts on acquire.
CREATE TABLE reminder_delivery_lease (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    fence_term TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE time_slots (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    civil_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    timezone TEXT NOT NULL,
    color TEXT,
    recurrence_rule TEXT,
    recurrence_parent_id TEXT REFERENCES time_slots(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    CHECK (start_time < end_time),
    CHECK (recurrence_parent_id IS NULL OR recurrence_parent_id != id)
);
CREATE INDEX idx_time_slots_date ON time_slots(civil_date, start_time, id);
CREATE INDEX idx_time_slots_project ON time_slots(project_id);
CREATE INDEX idx_time_slots_parent ON time_slots(recurrence_parent_id);

CREATE TABLE time_blocks (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    slot_id TEXT REFERENCES time_slots(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    civil_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    timezone TEXT NOT NULL,
    color TEXT,
    locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
    recurrence_rule TEXT,
    recurrence_parent_id TEXT REFERENCES time_blocks(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    CHECK (start_time < end_time),
    CHECK (recurrence_parent_id IS NULL OR recurrence_parent_id != id)
);
CREATE INDEX idx_time_blocks_date ON time_blocks(civil_date, start_time, id);
CREATE INDEX idx_time_blocks_task ON time_blocks(task_id);
CREATE INDEX idx_time_blocks_slot ON time_blocks(slot_id);
CREATE INDEX idx_time_blocks_parent ON time_blocks(recurrence_parent_id);

-- Ordered slot membership. Max 100 tasks/slot is enforced by application later.
CREATE TABLE time_slot_tasks (
    slot_id TEXT NOT NULL REFERENCES time_slots(id) ON DELETE CASCADE,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    PRIMARY KEY (slot_id, task_id),
    UNIQUE (slot_id, position)
);
CREATE INDEX idx_time_slot_tasks_task ON time_slot_tasks(task_id);
",
    )?;

    Ok(())
}

/// Add normalized schema-v7 portable-plugin persistence authority.
fn apply_v7(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    transaction.execute_batch(
        r#"
CREATE TABLE plugin_profile_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    next_package_generation INTEGER NOT NULL CHECK (next_package_generation >= 1),
    updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 35)
);

CREATE TABLE plugins (
    plugin_id TEXT PRIMARY KEY CHECK (
        length(CAST(plugin_id AS BLOB)) BETWEEN 1 AND 64
        AND plugin_id = lower(plugin_id)
        AND plugin_id NOT GLOB '*[^a-z0-9-]*'
        AND plugin_id NOT LIKE '-%' AND plugin_id NOT LIKE '%-'
        AND plugin_id NOT LIKE '%--%'
    ),
    package_generation INTEGER NOT NULL UNIQUE CHECK (package_generation >= 1),
    activation_epoch INTEGER NOT NULL CHECK (activation_epoch >= 0),
    package_sha256 TEXT NOT NULL UNIQUE CHECK (
        length(package_sha256) = 64
        AND package_sha256 = lower(package_sha256)
        AND package_sha256 NOT GLOB '*[^0-9a-f]*'
    ),
    component_sha256 TEXT NOT NULL CHECK (
        length(component_sha256) = 64
        AND component_sha256 = lower(component_sha256)
        AND component_sha256 NOT GLOB '*[^0-9a-f]*'
    ),
    publisher_key_id TEXT NOT NULL CHECK (
        length(publisher_key_id) = 64
        AND publisher_key_id = lower(publisher_key_id)
        AND publisher_key_id NOT GLOB '*[^0-9a-f]*'
    ),
    version TEXT NOT NULL CHECK (length(CAST(version AS BLOB)) BETWEEN 1 AND 64),
    manifest_json TEXT NOT NULL CHECK (
        length(CAST(manifest_json AS BLOB)) BETWEEN 1 AND 65536
    ),
    permission_hash TEXT NOT NULL CHECK (
        length(permission_hash) = 64
        AND permission_hash = lower(permission_hash)
        AND permission_hash NOT GLOB '*[^0-9a-f]*'
    ),
    compatibility TEXT NOT NULL CHECK (
        length(CAST(compatibility AS BLOB)) BETWEEN 1 AND 128
    ),
    desired_enabled INTEGER NOT NULL CHECK (desired_enabled IN (0, 1)),
    runtime_state TEXT NOT NULL CHECK (runtime_state IN (
        'disabled', 'starting', 'active', 'degraded', 'failed', 'suspended',
        'reverify_required'
    )),
    failure_count INTEGER NOT NULL CHECK (failure_count BETWEEN 0 AND 3),
    last_error_code TEXT CHECK (
        last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 64
    ),
    next_retry_at TEXT CHECK (
        next_retry_at IS NULL OR length(next_retry_at) BETWEEN 20 AND 35
    ),
    installed_at TEXT NOT NULL CHECK (length(installed_at) BETWEEN 20 AND 35),
    updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 35),
    UNIQUE (plugin_id, package_generation),
    UNIQUE (plugin_id, package_generation, permission_hash),
    UNIQUE (plugin_id, package_generation, package_sha256),
    UNIQUE (plugin_id, package_generation, activation_epoch)
);
CREATE INDEX idx_plugins_runtime ON plugins(desired_enabled, runtime_state, plugin_id);
CREATE INDEX idx_plugins_publisher ON plugins(publisher_key_id, plugin_id);

CREATE TABLE plugin_grants (
    plugin_id TEXT NOT NULL,
    package_generation INTEGER NOT NULL CHECK (package_generation >= 1),
    capability TEXT NOT NULL CHECK (length(capability) BETWEEN 1 AND 32),
    scope_json TEXT NOT NULL CHECK (length(CAST(scope_json AS BLOB)) BETWEEN 2 AND 65536),
    scope_hash TEXT NOT NULL CHECK (
        length(scope_hash) = 64 AND scope_hash = lower(scope_hash)
        AND scope_hash NOT GLOB '*[^0-9a-f]*'
    ),
    permission_hash TEXT NOT NULL CHECK (
        length(permission_hash) = 64 AND permission_hash = lower(permission_hash)
        AND permission_hash NOT GLOB '*[^0-9a-f]*'
    ),
    granted_at TEXT NOT NULL CHECK (length(granted_at) BETWEEN 20 AND 35),
    PRIMARY KEY (plugin_id, capability, scope_hash),
    FOREIGN KEY (plugin_id, package_generation, permission_hash)
        REFERENCES plugins(plugin_id, package_generation, permission_hash) ON DELETE CASCADE
);
CREATE INDEX idx_plugin_grants_generation
    ON plugin_grants(plugin_id, package_generation, permission_hash);

CREATE TABLE plugin_publisher_trust (
    key_id TEXT PRIMARY KEY CHECK (
        length(key_id) = 64 AND key_id = lower(key_id)
        AND key_id NOT GLOB '*[^0-9a-f]*'
    ),
    public_key BLOB NOT NULL CHECK (length(public_key) = 32),
    status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
    trusted_at TEXT NOT NULL CHECK (length(trusted_at) BETWEEN 20 AND 35),
    revoked_at TEXT CHECK (revoked_at IS NULL OR length(revoked_at) BETWEEN 20 AND 35),
    CHECK ((status = 'active' AND revoked_at IS NULL)
        OR (status = 'revoked' AND revoked_at IS NOT NULL))
);
CREATE INDEX idx_plugin_publisher_trust_status
    ON plugin_publisher_trust(status, key_id);

CREATE TABLE plugin_policy (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    community_enabled INTEGER NOT NULL DEFAULT 0 CHECK (community_enabled IN (0, 1)),
    updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 35)
);

CREATE TABLE plugin_settings (
    plugin_id TEXT NOT NULL REFERENCES plugins(plugin_id) ON DELETE CASCADE,
    setting_key TEXT NOT NULL CHECK (
        length(CAST(setting_key AS BLOB)) BETWEEN 1 AND 64
        AND setting_key = lower(setting_key)
        AND setting_key NOT GLOB '*[^a-z0-9-]*'
        AND setting_key NOT LIKE '-%' AND setting_key NOT LIKE '%-'
        AND setting_key NOT LIKE '%--%'
    ),
    value_json TEXT NOT NULL CHECK (length(CAST(value_json AS BLOB)) <= 65536),
    updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 35),
    PRIMARY KEY (plugin_id, setting_key)
);

CREATE TABLE plugin_kv (
    plugin_id TEXT NOT NULL REFERENCES plugins(plugin_id) ON DELETE CASCADE,
    key TEXT NOT NULL CHECK (length(CAST(key AS BLOB)) BETWEEN 1 AND 128),
    value BLOB NOT NULL CHECK (typeof(value) = 'blob' AND length(value) <= 65536),
    updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 35),
    PRIMARY KEY (plugin_id, key)
);

CREATE TABLE plugin_event_cursors (
    plugin_id TEXT PRIMARY KEY REFERENCES plugins(plugin_id) ON DELETE CASCADE,
    event_epoch TEXT NOT NULL CHECK (length(event_epoch) = 36),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    resync_required INTEGER NOT NULL CHECK (resync_required IN (0, 1)),
    updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 35)
);
CREATE INDEX idx_plugin_event_cursors_resync
    ON plugin_event_cursors(resync_required, plugin_id);

CREATE TABLE plugin_dependency_locks (
    plugin_id TEXT NOT NULL REFERENCES plugins(plugin_id) ON DELETE CASCADE,
    dependency_id TEXT NOT NULL REFERENCES plugins(plugin_id) ON DELETE RESTRICT,
    version_requirement TEXT NOT NULL CHECK (
        length(CAST(version_requirement AS BLOB)) BETWEEN 1 AND 128
    ),
    resolved_version TEXT NOT NULL CHECK (
        length(CAST(resolved_version AS BLOB)) BETWEEN 1 AND 64
    ),
    dependency_package_generation INTEGER NOT NULL CHECK (dependency_package_generation >= 1),
    dependency_package_sha256 TEXT NOT NULL CHECK (
        length(dependency_package_sha256) = 64
        AND dependency_package_sha256 = lower(dependency_package_sha256)
        AND dependency_package_sha256 NOT GLOB '*[^0-9a-f]*'
    ),
    updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 35),
    PRIMARY KEY (plugin_id, dependency_id),
    CHECK (plugin_id <> dependency_id),
    FOREIGN KEY (dependency_id, dependency_package_generation, dependency_package_sha256)
        REFERENCES plugins(plugin_id, package_generation, package_sha256) ON DELETE RESTRICT
);
CREATE INDEX idx_plugin_dependency_locks_dependency
    ON plugin_dependency_locks(dependency_id, plugin_id);

CREATE TABLE plugin_invocations (
    operation_id TEXT PRIMARY KEY CHECK (length(operation_id) = 36),
    plugin_id TEXT NOT NULL,
    package_generation INTEGER NOT NULL CHECK (package_generation >= 1),
    activation_epoch INTEGER NOT NULL CHECK (activation_epoch > 0),
    hook_kind TEXT NOT NULL CHECK (
        hook_kind IN ('invoke_command', 'handle_event', 'handle_surface_action', 'resync')
    ),
    entry_id TEXT NOT NULL CHECK (length(CAST(entry_id AS BLOB)) BETWEEN 1 AND 64),
    request_hash TEXT NOT NULL CHECK (
        length(request_hash) = 64 AND request_hash = lower(request_hash)
        AND request_hash NOT GLOB '*[^0-9a-f]*'
    ),
    delivery_id TEXT NOT NULL CHECK (length(delivery_id) = 36),
    state TEXT NOT NULL CHECK (state IN (
        'reserved', 'dispatching_http', 'effect_committing', 'ambiguous_http'
    )),
    error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 64),
    created_at TEXT NOT NULL CHECK (length(created_at) BETWEEN 20 AND 35),
    updated_at TEXT NOT NULL CHECK (length(updated_at) BETWEEN 20 AND 35),
    retain_until TEXT NOT NULL CHECK (length(retain_until) BETWEEN 20 AND 35),
    FOREIGN KEY (plugin_id, package_generation, activation_epoch)
        REFERENCES plugins(plugin_id, package_generation, activation_epoch) ON DELETE CASCADE
);
CREATE INDEX idx_plugin_invocations_plugin_state
    ON plugin_invocations(plugin_id, state, operation_id);
CREATE INDEX idx_plugin_invocations_retention
    ON plugin_invocations(retain_until, operation_id);

INSERT INTO plugin_profile_state(singleton, next_package_generation, updated_at)
VALUES (1, 1, '1970-01-01T00:00:00Z');
INSERT INTO plugin_policy(singleton, community_enabled, updated_at)
VALUES (1, 0, '1970-01-01T00:00:00Z');
"#,
    )?;
    Ok(())
}

/// Add schema-v6 AI chat/memory/approval tables and expand settings with AI/voice defaults.
fn apply_v6(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    use junban_domain::AppSettings;

    transaction.execute_batch(
        r#"
CREATE TABLE ai_sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL CHECK (length(title) > 0 AND length(title) <= 200),
    status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
    message_count INTEGER NOT NULL CHECK (message_count >= 0 AND message_count <= 500),
    content_bytes INTEGER NOT NULL CHECK (content_bytes >= 0 AND content_bytes <= 33554432),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_message_at TEXT
);
CREATE INDEX idx_ai_sessions_updated ON ai_sessions(updated_at DESC, id);

CREATE TABLE ai_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
    status TEXT NOT NULL CHECK (
        status IN ('pending', 'streaming', 'completed', 'failed', 'cancelled')
    ),
    content_json TEXT NOT NULL,
    content_bytes INTEGER NOT NULL CHECK (content_bytes >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (session_id, sequence)
);
CREATE INDEX idx_ai_messages_session_sequence ON ai_messages(session_id, sequence);
CREATE INDEX idx_ai_messages_turn ON ai_messages(session_id, turn_id);

CREATE TABLE ai_memories (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL CHECK (length(content) > 0 AND length(content) <= 10000),
    content_bytes INTEGER NOT NULL CHECK (content_bytes > 0 AND content_bytes <= 10000),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_ai_memories_updated ON ai_memories(updated_at DESC, id);

CREATE TABLE ai_session_memories (
    session_id TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
    memory_id TEXT NOT NULL REFERENCES ai_memories(id) ON DELETE CASCADE,
    PRIMARY KEY (session_id, memory_id)
);
CREATE INDEX idx_ai_session_memories_memory ON ai_session_memories(memory_id);

CREATE TABLE ai_tool_approvals (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK (generation >= 0),
    tool_name TEXT NOT NULL CHECK (length(tool_name) > 0 AND length(tool_name) <= 64),
    arguments_json TEXT NOT NULL,
    arguments_bytes INTEGER NOT NULL CHECK (arguments_bytes >= 0 AND arguments_bytes <= 131072),
    action_hash TEXT NOT NULL CHECK (length(action_hash) = 64),
    status TEXT NOT NULL CHECK (
        status IN ('pending', 'approved', 'rejected', 'expired', 'consumed')
    ),
    expires_at TEXT NOT NULL,
    operation_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_ai_tool_approvals_session ON ai_tool_approvals(session_id, status);
CREATE INDEX idx_ai_tool_approvals_run ON ai_tool_approvals(run_id, generation);

CREATE TABLE ai_run_state (
    run_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    assistant_message_id TEXT NOT NULL UNIQUE REFERENCES ai_messages(id) ON DELETE CASCADE,
    generation INTEGER NOT NULL CHECK (generation >= 0),
    state TEXT NOT NULL CHECK (
        state IN (
            'running', 'awaiting_approval', 'dispatching',
            'completed', 'failed', 'cancelled'
        )
    ),
    approval_id TEXT REFERENCES ai_tool_approvals(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_ai_run_state_session ON ai_run_state(session_id, state);
-- Bounded startup dispatch recovery probes by state and stable run identity.
CREATE INDEX idx_ai_run_state_state ON ai_run_state(state, run_id);
-- Restore validation probes terminal approvals by approval_id; keep that path indexed.
CREATE INDEX idx_ai_run_state_approval
    ON ai_run_state(approval_id)
    WHERE approval_id IS NOT NULL;

CREATE UNIQUE INDEX idx_ai_messages_daily_briefing_active
    ON ai_messages(json_extract(content_json, '$.briefing_date'))
    WHERE role = 'assistant'
      AND status IN ('streaming', 'completed')
      AND json_type(content_json, '$.briefing_date') = 'text';
CREATE INDEX idx_ai_messages_briefing_date
    ON ai_messages(json_extract(content_json, '$.briefing_date'), status, id)
    WHERE role = 'assistant'
      AND json_type(content_json, '$.briefing_date') = 'text';

CREATE TABLE IF NOT EXISTS ai_response_invalidations (
    run_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    invalidating_operation_id TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_response_invalidations_session
    ON ai_response_invalidations(session_id, run_id);
CREATE INDEX IF NOT EXISTS idx_ai_response_invalidations_expiry
    ON ai_response_invalidations(expires_at, run_id);

CREATE TABLE ai_quota (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    session_count INTEGER NOT NULL CHECK (session_count >= 0 AND session_count <= 500),
    total_content_bytes INTEGER NOT NULL CHECK (
        total_content_bytes >= 0 AND total_content_bytes <= 134217728
    ),
    memory_count INTEGER NOT NULL CHECK (memory_count >= 0 AND memory_count <= 500),
    memory_content_bytes INTEGER NOT NULL CHECK (
        memory_content_bytes >= 0 AND memory_content_bytes <= 5242880
    ),
    pending_approval_count INTEGER NOT NULL CHECK (
        pending_approval_count >= 0 AND pending_approval_count <= 128
    ),
    pending_approval_content_bytes INTEGER NOT NULL CHECK (
        pending_approval_content_bytes >= 0 AND pending_approval_content_bytes <= 1048576
    )
);
INSERT INTO ai_quota(
    singleton, session_count, total_content_bytes, memory_count, memory_content_bytes,
    pending_approval_count, pending_approval_content_bytes
) VALUES (1, 0, 0, 0, 0, 0, 0);
"#,
    )?;

    // Expand the typed settings aggregate with AI/voice defaults while preserving
    // every existing non-AI preference from the v5 settings_json row.
    let existing_json: Option<String> = transaction
        .query_row(
            "SELECT value_json FROM app_settings WHERE key = 'settings_json'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let mut settings = if let Some(json) = existing_json {
        serde_json::from_str::<AppSettings>(&json).map_err(|error| {
            migration_err(format!("invalid settings_json before v6 migrate: {error}"))
        })?
    } else {
        AppSettings::default_settings()
    };
    // Force disabled cloud AI/speech defaults when sections were absent (serde default)
    // or when an older snapshot somehow enabled them without Wave-1 authority.
    if settings.ai.credential_id.is_some() || settings.ai.enabled {
        settings.ai = settings.ai.cleared_for_restore();
    }
    if settings.voice.cloud_speech_enabled
        || settings.voice.stt_credential_id.is_some()
        || settings.voice.tts_credential_id.is_some()
    {
        settings.voice = settings.voice.cleared_for_restore();
    }
    settings
        .validate()
        .map_err(|error| migration_err(format!("settings invalid after v6 migrate: {error}")))?;
    let settings_json =
        serde_json::to_string(&settings).map_err(|error| migration_err(error.to_string()))?;
    let updated_at = Timestamp::now().to_string();
    let updated = transaction.execute(
        "UPDATE app_settings SET value_json = ?1, updated_at = ?2 WHERE key = 'settings_json'",
        rusqlite::params![settings_json, updated_at],
    )?;
    if updated != 1 {
        transaction.execute(
            "INSERT INTO app_settings(key, value_json, updated_at) VALUES ('settings_json', ?1, ?2)",
            rusqlite::params![settings_json, updated_at],
        )?;
    }

    Ok(())
}

/// Expand settings into a typed aggregate and stamp a durable event-history epoch.
///
/// Only a new profile receives the new-profile defaults; an upgraded one keeps
/// everything it already showed.
fn apply_v5(
    transaction: &Transaction<'_>,
    new_profile: bool,
    desktop: bool,
) -> rusqlite::Result<()> {
    use junban_domain::{AppSettings, NudgeRuleKind, NudgeRuleSettings, TaskId, WorkHours};

    // Capture any Phase 3 allowlisted temporal keys before rebuilding the table.
    let mut legacy: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    if let Ok(mut statement) = transaction.prepare("SELECT key, value_json FROM app_settings") {
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (key, value) = row?;
            legacy.insert(key, value);
        }
    }

    transaction.execute_batch(
        "
DROP TABLE IF EXISTS app_settings;
CREATE TABLE app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
",
    )?;

    // Existing profiles always receive one generated epoch during migration.
    // TaskId::new() is a random UUID string without adding a storage uuid dep.
    let event_epoch = TaskId::new().as_uuid().to_string();
    let has_event_epoch: bool = {
        let mut statement = transaction.prepare("PRAGMA table_info(app_state)")?;
        let mut rows = statement.query_map([], |row| row.get::<_, String>(1))?;
        let mut found = false;
        for name in rows.by_ref() {
            if name? == "event_epoch" {
                found = true;
                break;
            }
        }
        found
    };
    if !has_event_epoch {
        transaction.execute_batch(ADD_EVENT_EPOCH)?;
    }
    transaction.execute(
        "UPDATE app_state SET event_epoch = ?1 WHERE singleton = 1",
        [&event_epoch],
    )?;

    let mut settings = if new_profile {
        AppSettings::default_settings()
    } else {
        AppSettings::everything_enabled()
    };

    if let Some(raw) = legacy.get("week_start")
        && let Ok(week_start) = parse_legacy_week_start(raw)
    {
        settings.date_time.week_start = week_start;
    }
    if let Some(raw) = legacy.get("capacity")
        && let Ok(capacity) = parse_legacy_capacity(raw)
    {
        settings.planning.capacity_minutes = capacity;
    }
    if let Some(raw) = legacy.get("work_hours")
        && let Ok(hours) = serde_json::from_str::<WorkHours>(raw)
        && WorkHours::new(hours.start_minute, hours.end_minute).is_ok()
    {
        settings.planning.work_hours = Some(hours);
    }
    if let Some(raw) = legacy.get("nudge_rules")
        && let Ok(rules) = serde_json::from_str::<Vec<NudgeRuleSettings>>(raw)
    {
        let mut seen = Vec::new();
        let mut clean = Vec::new();
        for rule in rules {
            if !seen.contains(&rule.kind) && NudgeRuleKind::ALL.contains(&rule.kind) {
                seen.push(rule.kind);
                // Only stale_task evaluation consumes a threshold; drop inert values.
                let threshold = if rule.kind == NudgeRuleKind::StaleTask {
                    rule.threshold
                } else {
                    None
                };
                clean.push(NudgeRuleSettings::new(rule.kind, rule.enabled, threshold));
            }
        }
        if !clean.is_empty() {
            settings.planning.nudge_rules = clean;
        }
    }
    if let Some(raw) = legacy.get("notification_channels")
        && let Ok(channels) = parse_legacy_channels(raw)
    {
        settings.notifications.channels = channels;
    } else if new_profile && desktop {
        use junban_domain::{ReminderChannel, ReminderChannelSet};
        settings.notifications.channels = ReminderChannelSet::new(vec![
            ReminderChannel::InApp,
            ReminderChannel::Sound,
            ReminderChannel::Native,
        ])
        .map_err(|error| migration_err(error.to_string()))?;
    }

    settings.validate().map_err(|error| {
        migration_err(format!(
            "default settings invalid after v5 migrate: {error}"
        ))
    })?;

    let settings_json =
        serde_json::to_string(&settings).map_err(|error| migration_err(error.to_string()))?;
    let updated_at = Timestamp::now().to_string();
    transaction.execute(
        "INSERT INTO app_settings(key, value_json, updated_at) VALUES (?1, ?2, ?3)",
        rusqlite::params!["settings_json", settings_json, updated_at],
    )?;

    Ok(())
}

fn parse_legacy_week_start(raw: &str) -> Result<junban_domain::WeekStart, ()> {
    if let Ok(value) = serde_json::from_str::<junban_domain::WeekStart>(raw) {
        return Ok(value);
    }
    if let Ok(wrapper) = serde_json::from_str::<serde_json::Value>(raw) {
        if let Some(day) = wrapper.get("day").and_then(|v| v.as_str()) {
            return junban_domain::WeekStart::parse(day).map_err(|_| ());
        }
        if let Some(day) = wrapper.as_str() {
            return junban_domain::WeekStart::parse(day).map_err(|_| ());
        }
    }
    junban_domain::WeekStart::parse(raw.trim_matches('"')).map_err(|_| ())
}

fn parse_legacy_capacity(raw: &str) -> Result<u32, ()> {
    if let Ok(value) = serde_json::from_str::<u32>(raw) {
        return Ok(value);
    }
    if let Ok(wrapper) = serde_json::from_str::<serde_json::Value>(raw) {
        if let Some(value) = wrapper.as_u64() {
            return u32::try_from(value).map_err(|_| ());
        }
        if let Some(value) = wrapper
            .get("daily_capacity")
            .and_then(|v| v.as_u64())
            .or_else(|| wrapper.get("capacity_minutes").and_then(|v| v.as_u64()))
        {
            return u32::try_from(value).map_err(|_| ());
        }
    }
    raw.parse().map_err(|_| ())
}

fn parse_legacy_channels(raw: &str) -> Result<junban_domain::ReminderChannelSet, ()> {
    if let Ok(set) = serde_json::from_str::<junban_domain::ReminderChannelSet>(raw)
        && !set.as_slice().is_empty()
    {
        return Ok(set);
    }
    if let Ok(channels) = serde_json::from_str::<Vec<junban_domain::ReminderChannel>>(raw) {
        return junban_domain::ReminderChannelSet::new(channels).map_err(|_| ());
    }
    Err(())
}

/// Persist the transition into the current cancelled state independently of mutable edits.
fn apply_v4(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    transaction.execute_batch(
        "
ALTER TABLE tasks ADD COLUMN cancelled_at TEXT;

-- Existing v3 task activity records status changes. Backfill only current
-- cancellations from their latest transition; the fallback covers externally
-- modified profiles that lack that durable activity record.
UPDATE tasks
SET cancelled_at = COALESCE(
    (
        SELECT created_at
        FROM task_activity
        WHERE task_id = tasks.id
          AND field = 'status'
          AND new_value = 'cancelled'
        ORDER BY revision DESC, sequence DESC
        LIMIT 1
    ),
    updated_at
)
WHERE status = 'cancelled';
",
    )?;

    reconcile_v3_undo_task_snapshots(transaction)
}

/// Add the v4 cancellation transition to retained v3 task snapshots.
///
/// Undo snapshots use the task revision they captured, so the latest durable
/// cancellation no newer than that revision is the exact transition represented
/// by the snapshot. Rewriting the undo row in the v4 transaction keeps live rows
/// and their conflict-validation material atomic across migration retries.
fn reconcile_v3_undo_task_snapshots(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    let mut last_source_operation_id: Option<String> = None;
    loop {
        let read_payload = |row: &rusqlite::Row<'_>| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        };
        let row = if let Some(last_source_operation_id) = last_source_operation_id.as_deref() {
            transaction
                .query_row(
                    "SELECT source_operation_id, inverse_json, post_image_json
                     FROM operation_undo
                     WHERE source_operation_id > ?1
                     ORDER BY source_operation_id
                     LIMIT 1",
                    [last_source_operation_id],
                    read_payload,
                )
                .optional()?
        } else {
            transaction
                .query_row(
                    "SELECT source_operation_id, inverse_json, post_image_json
                     FROM operation_undo
                     ORDER BY source_operation_id
                     LIMIT 1",
                    [],
                    read_payload,
                )
                .optional()?
        };
        let Some((source_operation_id, inverse_json, post_image_json)) = row else {
            break;
        };

        let mut inverse: Inverse = serde_json::from_str(&inverse_json).map_err(|error| {
            migration_err(format!(
                "invalid inverse_json for operation {source_operation_id}: {error}"
            ))
        })?;
        let mut post: PostImage = serde_json::from_str(&post_image_json).map_err(|error| {
            migration_err(format!(
                "invalid post_image_json for operation {source_operation_id}: {error}"
            ))
        })?;

        let mut changed = reconcile_inverse_tasks(transaction, &mut inverse)?;
        for task in post.tasks.values_mut() {
            changed |= reconcile_task_snapshot(transaction, task)?;
        }
        if !changed {
            last_source_operation_id = Some(source_operation_id);
            continue;
        }

        let inverse_json = serde_json::to_string(&inverse).map_err(|error| {
            migration_err(format!(
                "could not rewrite inverse_json for operation {source_operation_id}: {error}"
            ))
        })?;
        let post_image_json = serde_json::to_string(&post).map_err(|error| {
            migration_err(format!(
                "could not rewrite post_image_json for operation {source_operation_id}: {error}"
            ))
        })?;
        transaction.execute(
            "UPDATE operation_undo SET inverse_json = ?1, post_image_json = ?2
             WHERE source_operation_id = ?3",
            rusqlite::params![inverse_json, post_image_json, source_operation_id],
        )?;
        last_source_operation_id = Some(source_operation_id);
    }

    Ok(())
}

fn reconcile_inverse_tasks(
    transaction: &Transaction<'_>,
    inverse: &mut Inverse,
) -> rusqlite::Result<bool> {
    let tasks = match inverse {
        Inverse::RestoreClosure { closure } => &mut closure.tasks,
        Inverse::RestoreTasks { tasks, .. } | Inverse::RestoreImport { tasks, .. } => tasks,
        Inverse::ReverseCompletion { sources, .. } => sources,
        Inverse::DeleteTasks { .. }
        | Inverse::DeleteImport { .. }
        | Inverse::RestoreOrders { .. }
        | Inverse::RestoreComment { .. }
        | Inverse::RestoreRelation { .. } => return Ok(false),
    };

    let mut changed = false;
    for task in tasks {
        changed |= reconcile_task_snapshot(transaction, task)?;
    }
    Ok(changed)
}

fn reconcile_task_snapshot(
    transaction: &Transaction<'_>,
    task: &mut Task,
) -> rusqlite::Result<bool> {
    if task.status != TaskStatus::Cancelled || task.cancelled_at.is_some() {
        return Ok(false);
    }

    let revision = i64::try_from(task.revision)
        .map_err(|error| migration_err(format!("invalid task snapshot revision: {error}")))?;
    let cancelled_at: Option<String> = transaction
        .query_row(
            "SELECT created_at
             FROM task_activity
             WHERE task_id = ?1
               AND field = 'status'
               AND new_value = 'cancelled'
               AND revision <= ?2
             ORDER BY revision DESC, sequence DESC
             LIMIT 1",
            rusqlite::params![task.id.to_string(), revision],
            |row| row.get(0),
        )
        .optional()?;
    task.cancelled_at = Some(match cancelled_at {
        Some(value) => value.parse().map_err(|error| {
            migration_err(format!(
                "invalid cancellation activity timestamp for task {}: {error}",
                task.id
            ))
        })?,
        None => task.updated_at,
    });
    Ok(true)
}

/// All opens of the same affected epoch share one immutable original, even
/// while the operator edits the graph before fully resolving its cycles.
pub(super) fn preserve_relation_repair_original(
    connection: &Connection,
    profile_dir: &Path,
) -> rusqlite::Result<()> {
    fn identity(db: &Connection) -> rusqlite::Result<(String, i64)> {
        db.query_row(
            "SELECT event_epoch, global_revision FROM app_state WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
    }
    let (epoch, revision) = identity(connection)?;
    let epoch_id = TaskId::parse(&epoch).map_err(|_| migration_err("invalid profile epoch"))?;
    let path = ensure_backup_dirs(profile_dir)?.join(format!(
        "pre-relation-repair-{epoch_id}{PRE_MIGRATION_BACKUP_SUFFIX}"
    ));
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => {
            let original = open_readonly(&path)?;
            validate_pre_migration_backup(&original, CURRENT_SCHEMA_VERSION)?;
            let (original_epoch, original_revision) = identity(&original)?;
            if original_epoch != epoch
                || original_revision > revision
                || !crate::detail_ops::contains_dependency_cycle(&original)?
            {
                return Err(migration_err(
                    "relation repair original does not match the affected profile",
                ));
            }
            // A previous successful rename may have reported a directory-sync
            // failure. Require that entry to be durable before admitting edits.
            crate::sync_private_file_parent(&path).map_err(io_to_sqlite)
        }
        Ok(_) => Err(migration_err(
            "relation repair original is not a regular file",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            create_verified_snapshot_at(connection, CURRENT_SCHEMA_VERSION, &path)
        }
        Err(error) => Err(io_to_sqlite(error)),
    }
}

/// Verify and durably publish a WAL-safe, standalone snapshot without changing the
/// live connection. The exact original schema may differ from today's authority.
pub(super) fn create_verified_pre_migration_backup(
    connection: &Connection,
    profile_dir: &Path,
    expected_version: i64,
    prefix: &str,
) -> rusqlite::Result<PathBuf> {
    let backup_dir = ensure_backup_dirs(profile_dir)?;
    let stamp = backup_timestamp_label(Timestamp::now());
    let backup_path = backup_dir.join(format!(
        "{prefix}{stamp}-{}{PRE_MIGRATION_BACKUP_SUFFIX}",
        TaskId::new(),
    ));
    create_verified_snapshot_at(connection, expected_version, &backup_path)?;
    Ok(backup_path)
}

fn create_verified_snapshot_at(
    connection: &Connection,
    expected_version: i64,
    backup_path: &Path,
) -> rusqlite::Result<()> {
    let (file, temp) = crate::create_private_artifact_temp(backup_path).map_err(io_to_sqlite)?;
    drop(file);
    let result = (|| {
        let mut copy = Connection::open(&temp)?;
        {
            let backup = Backup::new(connection, &mut copy)?;
            if !matches!(backup.step(-1)?, StepResult::Done) {
                return Err(migration_err(
                    "SQLite did not complete the pre-migration snapshot",
                ));
            }
        }
        let mode: String = copy.query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))?;
        if mode != "delete" {
            return Err(migration_err(
                "pre-migration snapshot is not a standalone database",
            ));
        }
        drop(copy);
        verify_pre_migration_backup(&temp, expected_version)?;
        fs::OpenOptions::new()
            .write(true)
            .open(&temp)
            .and_then(|file| file.sync_all())
            .map_err(io_to_sqlite)?;
        crate::publish_private_artifact(&temp, backup_path, false).map_err(|error| {
            migration_err(format!("could not publish pre-migration snapshot: {error}"))
        })?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn ensure_backup_dirs(profile_dir: &Path) -> rusqlite::Result<PathBuf> {
    let backups = profile_dir.join("backups");
    let migration = profile_dir.join(PRE_MIGRATION_BACKUP_DIR);
    crate::ensure_private_dir(&backups).map_err(io_to_sqlite)?;
    crate::ensure_private_dir(&migration).map_err(io_to_sqlite)?;
    crate::sync_directory(profile_dir).map_err(io_to_sqlite)?;
    crate::sync_directory(&backups).map_err(io_to_sqlite)?;
    Ok(migration)
}

fn verify_pre_migration_backup(path: &Path, expected_version: i64) -> rusqlite::Result<()> {
    let connection = open_readonly(path)?;
    validate_pre_migration_backup(&connection, expected_version)
}

fn validate_pre_migration_backup(
    connection: &Connection,
    expected_version: i64,
) -> rusqlite::Result<()> {
    assert_migration_history(connection, expected_version)?;
    assert_integrity_clean(connection)?;
    assert_foreign_keys_clean(connection)
}

fn canonical_schema(version: i64) -> rusqlite::Result<Vec<MigrationSchemaObject>> {
    let mut connection = Connection::open_in_memory()?;
    connection.pragma_update(None, "foreign_keys", true)?;
    connection.execute_batch(MIGRATIONS_SCHEMA)?;
    for next in 1..=version {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        match next {
            1 => apply_v1(&transaction)?,
            2 => apply_v2(&transaction)?,
            3 => apply_v3(&transaction)?,
            4 => apply_v4(&transaction)?,
            5 => apply_v5(&transaction, true, false)?,
            6 => apply_v6(&transaction)?,
            7 => apply_v7(&transaction)?,
            _ => return Err(unsupported_schema(version)),
        }
        record_version(&transaction, next)?;
        transaction.commit()?;
    }
    read_user_schema(&connection)
}

#[derive(Debug, Eq, PartialEq)]
struct MigrationSchemaObject {
    object_type: String,
    name: String,
    table_name: String,
    sql: String,
}

fn read_user_schema(connection: &Connection) -> rusqlite::Result<Vec<MigrationSchemaObject>> {
    let mut statement = connection.prepare(
        "SELECT type, name, tbl_name, COALESCE(sql, '')
         FROM sqlite_schema
         WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
         ORDER BY type, name",
    )?;
    statement
        .query_map([], |row| {
            Ok(MigrationSchemaObject {
                object_type: row.get(0)?,
                name: row.get(1)?,
                table_name: row.get(2)?,
                sql: row.get(3)?,
            })
        })?
        .collect()
}

fn open_readonly(path: &Path) -> rusqlite::Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let connection = Connection::open_with_flags(path, flags)?;
    connection.pragma_update(None, "foreign_keys", true)?;
    Ok(connection)
}

fn integrity_check_ok(connection: &Connection) -> rusqlite::Result<bool> {
    let mut statement = connection.prepare("PRAGMA integrity_check")?;
    let mut rows = statement.query([])?;
    let mut messages = Vec::new();
    while let Some(row) = rows.next()? {
        messages.push(row.get::<_, String>(0)?);
    }
    Ok(messages.len() == 1 && messages[0] == "ok")
}

fn prune_pre_migration_backups(
    profile_dir: &Path,
    prefix: &str,
    failed_snapshot: Option<&Path>,
) -> rusqlite::Result<()> {
    let backup_dir = profile_dir.join(PRE_MIGRATION_BACKUP_DIR);
    if !backup_dir.exists() {
        return Ok(());
    }
    let mut backups = list_pre_migration_backups(&backup_dir, prefix)?;
    backups.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
    let retain = if let Some(failed_snapshot) = failed_snapshot {
        // Don't rely on timestamp order for the snapshot the caller just published.
        backups.retain(|path| path != failed_snapshot);
        backups.pop(); // Keep the oldest other snapshot as the first original.
        PRE_MIGRATION_BACKUP_RETAIN - 2
    } else {
        PRE_MIGRATION_BACKUP_RETAIN
    };
    for stale in backups.into_iter().skip(retain) {
        fs::remove_file(&stale).map_err(io_to_sqlite)?;
    }
    Ok(())
}

fn list_pre_migration_backups(backup_dir: &Path, prefix: &str) -> rusqlite::Result<Vec<PathBuf>> {
    let mut backups = Vec::new();
    for entry in fs::read_dir(backup_dir).map_err(io_to_sqlite)? {
        let path = entry.map_err(io_to_sqlite)?.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if name.starts_with(prefix) && name.ends_with(PRE_MIGRATION_BACKUP_SUFFIX) {
            backups.push(path);
        }
    }
    Ok(backups)
}

#[cfg(test)]
fn verify_pre_v2_backup(path: &Path) -> rusqlite::Result<()> {
    verify_pre_migration_backup(path, 2)
}

#[cfg(test)]
fn list_pre_v2_backups(backup_dir: &Path) -> rusqlite::Result<Vec<PathBuf>> {
    list_pre_migration_backups(backup_dir, PRE_V2_BACKUP_PREFIX)
}

fn backup_timestamp_label(now: Timestamp) -> String {
    // Fixed precision keeps same-second snapshot names chronological when pruned.
    format_reminder_timestamp(now).replace(':', "-")
}

fn io_to_sqlite(error: io::Error) -> rusqlite::Error {
    migration_err(format!("pre-migration backup I/O error: {error}"))
}

fn assert_migration_history(connection: &Connection, highest: i64) -> rusqlite::Result<()> {
    let mut statement =
        connection.prepare("SELECT version, applied_at FROM schema_migrations ORDER BY version")?;
    let mut rows = statement.query([])?;
    let mut expected_version = 1_i64;
    while let Some(row) = rows.next()? {
        let version: i64 = row.get(0)?;
        let applied_at: String = row.get(1)?;
        let timestamp = applied_at
            .parse::<Timestamp>()
            .map_err(|_| migration_err("schema migration timestamp is invalid"))?;
        if version != expected_version || version > highest || timestamp.to_string() != applied_at {
            return Err(migration_err("schema migration history is not canonical"));
        }
        expected_version += 1;
    }
    if expected_version != highest + 1 {
        return Err(migration_err("schema migration history is incomplete"));
    }
    Ok(())
}

fn assert_v7_authority(connection: &Connection) -> rusqlite::Result<()> {
    assert_migration_history(connection, CURRENT_SCHEMA_VERSION)?;
    let actual = read_user_schema(connection)?;
    let expected = canonical_schema(7)?;
    if actual != expected {
        return Err(migration_err(schema_mismatch_message(
            &actual, &expected, 7,
        )));
    }
    crate::plugin_validation::validate_plugin_authority(connection)
        .map_err(|_| migration_err("schema-v7 plugin authority validation failed"))
}

fn schema_mismatch_message(
    actual: &[MigrationSchemaObject],
    expected: &[MigrationSchemaObject],
    version: i64,
) -> String {
    let difference = actual
        .iter()
        .zip(expected)
        .find(|(left, right)| left != right)
        .map_or_else(
            || {
                format!(
                    "object count actual={} expected={}",
                    actual.len(),
                    expected.len()
                )
            },
            |(left, right)| format!("object actual={} expected={}", left.name, right.name),
        );
    format!("database schema does not match canonical schema v{version}: {difference}")
}

fn assert_integrity_clean(connection: &Connection) -> rusqlite::Result<()> {
    if integrity_check_ok(connection)? {
        Ok(())
    } else {
        Err(migration_err(
            "schema migration failed PRAGMA integrity_check",
        ))
    }
}

#[cfg(test)]
thread_local! {
    static FAIL_BEFORE_V7_COMMIT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static FAIL_AFTER_V7_COMMIT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
static FAIL_HISTORICAL_MIGRATION_PROFILE: std::sync::Mutex<Option<PathBuf>> =
    std::sync::Mutex::new(None);

#[cfg(test)]
fn fail_before_v7_commit_if_injected(profile_dir: &Path) -> rusqlite::Result<()> {
    let mut fail_profile = FAIL_HISTORICAL_MIGRATION_PROFILE.lock().unwrap();
    let fail_worker = fail_profile.as_deref() == Some(profile_dir);
    if fail_worker {
        *fail_profile = None;
    }
    if fail_worker || FAIL_BEFORE_V7_COMMIT.with(|fail| fail.replace(false)) {
        return Err(migration_err("injected schema-v7 pre-commit failure"));
    }
    Ok(())
}

#[cfg(test)]
fn post_v7_commit_diagnostics() -> rusqlite::Result<()> {
    if FAIL_AFTER_V7_COMMIT.with(|fail| fail.replace(false)) {
        return Err(migration_err("injected post-commit diagnostic failure"));
    }
    Ok(())
}

fn migration_err(message: impl Into<String>) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error {
            code: rusqlite::ErrorCode::Unknown,
            extended_code: 1,
        },
        Some(message.into()),
    )
}

fn assert_foreign_keys_clean(connection: &Connection) -> rusqlite::Result<()> {
    let mut statement = connection.prepare("PRAGMA foreign_key_check")?;
    let mut rows = statement.query([])?;
    if let Some(row) = rows.next()? {
        let table: String = row.get(0)?;
        let rowid: i64 = row.get(1)?;
        let parent: String = row.get(2)?;
        let fkid: i64 = row.get(3)?;
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error {
                code: rusqlite::ErrorCode::ConstraintViolation,
                extended_code: 787,
            },
            Some(format!(
                "foreign_key_check failed: table={table} rowid={rowid} parent={parent} fkid={fkid}"
            )),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::HashSet, fs, path::PathBuf};

    use jiff::tz::TimeZone;
    use junban_app::{EventCatchUp, Repository, RepositoryError, TemporalContext};
    use junban_domain::{WeekStart, weekly_review_summary};

    use crate::{
        DATABASE_FILE, ProfileOwner, SqliteRepository,
        ops_types::{post_from_tasks, restore_tasks_inverse},
    };

    static V7_FAILURE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    struct TestDb {
        path: PathBuf,
        _dir: PathBuf,
    }

    impl TestDb {
        fn new() -> Self {
            let dir = crate::temp_profile();
            let path = dir.join(DATABASE_FILE);
            Self { path, _dir: dir }
        }

        fn profile_dir(&self) -> &std::path::Path {
            &self._dir
        }

        fn open(&self) -> Connection {
            let connection = Connection::open(&self.path).unwrap();
            connection
                .pragma_update(None, "foreign_keys", true)
                .unwrap();
            connection
                .pragma_update(None, "journal_mode", "WAL")
                .unwrap();
            connection
        }

        fn migrate(&self, connection: &mut Connection) -> rusqlite::Result<()> {
            migrate(connection, self.profile_dir())
        }
    }

    impl Drop for TestDb {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self._dir);
        }
    }

    #[test]
    fn fresh_desktop_defaults_to_native_without_rewriting_existing_preferences() {
        use junban_domain::{ReminderChannel, ReminderChannelSet, SettingsPatch};

        const BROWSER: [ReminderChannel; 2] = [ReminderChannel::InApp, ReminderChannel::Sound];
        let channels = |connection: &Connection| {
            crate::settings_ops::get_settings(connection)
                .unwrap()
                .notifications
                .channels
        };
        let web = TestDb::new();
        let mut connection = web.open();
        web.migrate(&mut connection).unwrap();
        assert_eq!(channels(&connection).as_slice(), BROWSER);
        migrate_for_owner(&mut connection, web.profile_dir(), true).unwrap();
        assert_eq!(channels(&connection).as_slice(), BROWSER);

        let desktop = TestDb::new();
        let mut connection = desktop.open();
        migrate_for_owner(&mut connection, desktop.profile_dir(), true).unwrap();
        assert_eq!(
            channels(&connection).as_slice(),
            [
                ReminderChannel::InApp,
                ReminderChannel::Sound,
                ReminderChannel::Native
            ]
        );
        assert_eq!(crate::tx::global_revision(&connection).unwrap(), 0);

        let mut opted_out = crate::settings_ops::get_settings(&connection)
            .unwrap()
            .notifications;
        opted_out.channels = ReminderChannelSet::new(BROWSER.to_vec()).unwrap();
        crate::settings_ops::patch_settings(
            &mut connection,
            OperationId::new(),
            SettingsPatch {
                notifications: Some(opted_out),
                ..Default::default()
            },
            Timestamp::now(),
        )
        .unwrap();
        drop(connection);
        let mut reopened = desktop.open();
        migrate_for_owner(&mut reopened, desktop.profile_dir(), true).unwrap();
        assert_eq!(channels(&reopened).as_slice(), BROWSER);
        assert_eq!(crate::tx::global_revision(&reopened).unwrap(), 1);
    }

    fn seed_v1_with_sample_rows(connection: &mut Connection) {
        connection.execute_batch(MIGRATIONS_SCHEMA).unwrap();
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        apply_v1(&transaction).unwrap();
        record_version(&transaction, 1).unwrap();
        transaction
            .execute(
                "INSERT INTO tasks(
                    id, title, due_date, status, completed_at, created_at, updated_at, revision
                ) VALUES (
                    '11111111-1111-7111-8111-111111111111',
                    'Legacy task',
                    '2026-07-28',
                    'pending',
                    NULL,
                    '2026-07-28T12:00:00Z',
                    '2026-07-28T12:00:00Z',
                    1
                )",
                [],
            )
            .unwrap();
        transaction
            .execute(
                "UPDATE app_state SET global_revision = 1 WHERE singleton = 1",
                [],
            )
            .unwrap();
        let snapshot = r#"{"id":"11111111-1111-7111-8111-111111111111","title":"Legacy task","due_date":"2026-07-28","status":"pending","completed_at":null,"created_at":"2026-07-28T12:00:00Z","updated_at":"2026-07-28T12:00:00Z","revision":1}"#;
        let receipt = format!(
            r#"{{"task":{snapshot},"event":{{"revision":1,"operation_id":"22222222-2222-7222-8222-222222222222","kind":"created","task_id":"11111111-1111-7111-8111-111111111111","task":{snapshot},"occurred_at":"2026-07-28T12:00:00Z"}}}}"#,
        );
        transaction
            .execute(
                "INSERT INTO operation_receipts(operation_id, request_json, response_json)
                 VALUES ('22222222-2222-7222-8222-222222222222', ?1, ?2)",
                params![
                    r#"{"action":"create","title":"Legacy task","due_date":"2026-07-28"}"#,
                    receipt
                ],
            )
            .unwrap();
        transaction
            .execute(
                "INSERT INTO activity(revision, operation_id, kind, task_id, created_at)
                 VALUES (
                    1,
                    '22222222-2222-7222-8222-222222222222',
                    'task.created',
                    '11111111-1111-7111-8111-111111111111',
                    '2026-07-28T12:00:00Z'
                 )",
                [],
            )
            .unwrap();
        transaction
            .execute(
                "INSERT INTO events(
                    revision, event_type, operation_id, task_id, task_json, occurred_at
                ) VALUES (
                    1,
                    'task.created',
                    '22222222-2222-7222-8222-222222222222',
                    '11111111-1111-7111-8111-111111111111',
                    ?1,
                    '2026-07-28T12:00:00Z'
                 )",
                [snapshot],
            )
            .unwrap();
        transaction.commit().unwrap();
    }

    fn seed_v2_with_sample_rows(connection: &mut Connection) {
        seed_v1_with_sample_rows(connection);
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        apply_v2(&transaction).unwrap();
        assert_foreign_keys_clean(&transaction).unwrap();
        record_version(&transaction, 2).unwrap();
        transaction.commit().unwrap();
    }

    fn seed_v3_with_sample_rows(connection: &mut Connection) {
        seed_v2_with_sample_rows(connection);
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        apply_v3(&transaction).unwrap();
        assert_foreign_keys_clean(&transaction).unwrap();
        record_version(&transaction, 3).unwrap();
        transaction.commit().unwrap();
    }

    fn v3_task_snapshot(
        id: &str,
        title: &str,
        status: TaskStatus,
        updated_at: &str,
        revision: u64,
    ) -> Task {
        let created_at = "2026-03-01T12:00:00Z".parse().unwrap();
        let mut task = Task::new(
            TaskId::parse(id).unwrap(),
            TaskTitle::new(title).unwrap(),
            None,
            created_at,
            revision,
        );
        task.status = status;
        task.updated_at = updated_at.parse().unwrap();
        task
    }

    fn insert_v3_task(connection: &Connection, task: &Task) {
        let status = match task.status {
            TaskStatus::Pending => "pending",
            TaskStatus::Completed => "completed",
            TaskStatus::Cancelled => "cancelled",
        };
        connection
            .execute(
                "INSERT INTO tasks(id, title, status, completed_at, created_at, updated_at, revision)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![
                    task.id.to_string(),
                    task.title.as_str(),
                    status,
                    task.completed_at.map(|value| value.to_string()),
                    task.created_at.to_string(),
                    task.updated_at.to_string(),
                    i64::try_from(task.revision).unwrap(),
                ],
            )
            .unwrap();
    }

    fn insert_v3_undo(
        connection: &Connection,
        source_operation_id: OperationId,
        source_revision: u64,
        inverse: &Inverse,
        post: &PostImage,
    ) -> (String, String) {
        let inverse_json = serde_json::to_string(inverse).unwrap();
        let post_image_json = serde_json::to_string(post).unwrap();
        connection
            .execute(
                "INSERT INTO operation_receipts(
                    operation_id, request_json, response_json, created_at, expires_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![
                    source_operation_id.to_string(),
                    "{\"op\":\"legacy\"}",
                    "{\"legacy\":true}",
                    "2026-03-01T12:00:00Z",
                    "2026-04-15T12:00:00Z",
                ],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO operation_undo(
                    source_operation_id, source_revision, inverse_json, post_image_json
                 ) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![
                    source_operation_id.to_string(),
                    i64::try_from(source_revision).unwrap(),
                    inverse_json,
                    post_image_json,
                ],
            )
            .unwrap();
        (inverse_json, post_image_json)
    }

    fn load_task(connection: &mut Connection, task_id: TaskId) -> Task {
        let transaction = connection.transaction().unwrap();
        let task = crate::rows::load_task(&transaction, task_id).unwrap();
        transaction.rollback().unwrap();
        task
    }

    fn pre_migration_backups(profile_dir: &std::path::Path) -> Vec<PathBuf> {
        let dir = profile_dir.join(PRE_MIGRATION_BACKUP_DIR);
        if !dir.exists() {
            return Vec::new();
        }
        list_pre_v2_backups(&dir).unwrap()
    }

    fn table_names(connection: &Connection) -> HashSet<String> {
        let mut statement = connection
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .unwrap();
        statement
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .map(|row| row.unwrap())
            .collect()
    }

    fn schema_object_exists(connection: &Connection, name: &str) -> bool {
        connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = ?1)",
                [name],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn reminder_authority_timestamps(connection: &Connection) -> Vec<String> {
        connection
            .query_row(
                "SELECT t.remind_at, occurrence.remind_at,
                        occurrence.claim_expires_at, occurrence.next_attempt_at,
                        occurrence.created_at, occurrence.updated_at,
                        lease.expires_at, lease.updated_at
                 FROM tasks AS t
                 JOIN reminder_occurrences AS occurrence ON occurrence.task_id = t.id
                 CROSS JOIN reminder_delivery_lease AS lease
                 WHERE t.id = 'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa'",
                [],
                |row| (0..8).map(|index| row.get(index)).collect(),
            )
            .unwrap()
    }

    fn task_columns(connection: &Connection) -> Vec<String> {
        let mut statement = connection.prepare("PRAGMA table_info(tasks)").unwrap();
        statement
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .map(|row| row.unwrap())
            .collect()
    }

    fn drop_v7_schema(connection: &Connection) {
        connection
            .execute_batch(
                "DROP TABLE IF EXISTS plugin_invocations;
                 DROP TABLE IF EXISTS plugin_dependency_locks;
                 DROP TABLE IF EXISTS plugin_event_cursors;
                 DROP TABLE IF EXISTS plugin_kv;
                 DROP TABLE IF EXISTS plugin_settings;
                 DROP TABLE IF EXISTS plugin_grants;
                 DROP TABLE IF EXISTS plugin_policy;
                 DROP TABLE IF EXISTS plugin_publisher_trust;
                 DROP TABLE IF EXISTS plugins;
                 DROP TABLE IF EXISTS plugin_profile_state;
                 DELETE FROM schema_migrations WHERE version = 7;",
            )
            .unwrap();
    }

    #[test]
    fn future_schema_version_is_rejected_without_mutation() {
        let db = TestDb::new();
        let mut connection = db.open();
        connection
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    applied_at TEXT NOT NULL
                 );
                 INSERT INTO schema_migrations(version, applied_at)
                 VALUES (99, '2026-07-28T12:00:00Z');
                 CREATE TABLE future_sentinel(value TEXT NOT NULL);
                 INSERT INTO future_sentinel(value) VALUES ('untouched');",
            )
            .unwrap();

        let error = db.migrate(&mut connection).unwrap_err().to_string();
        assert!(error.contains("newer than supported"));
        assert_eq!(current_version(&connection).unwrap(), 99);
        let sentinel: String = connection
            .query_row("SELECT value FROM future_sentinel", [], |row| row.get(0))
            .unwrap();
        assert_eq!(sentinel, "untouched");
        assert!(pre_migration_backups(db.profile_dir()).is_empty());
    }

    #[test]
    fn fresh_migrate_reaches_schema_v5_with_expected_tables() {
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();

        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );
        let tables = table_names(&connection);
        for name in [
            "app_state",
            "schema_migrations",
            "tasks",
            "operation_receipts",
            "activity",
            "events",
            "projects",
            "sections",
            "tags",
            "task_tags",
            "templates",
            "template_tags",
            "comments",
            "task_relations",
            "saved_filters",
            "task_activity",
            "operation_undo",
            "app_settings",
            "reminder_occurrences",
            "reminder_delivery_lease",
            "time_blocks",
            "time_slots",
            "time_slot_tasks",
            "ai_sessions",
            "ai_messages",
            "ai_memories",
            "ai_session_memories",
            "ai_tool_approvals",
            "ai_run_state",
            "ai_response_invalidations",
            "ai_quota",
            "plugin_profile_state",
            "plugins",
            "plugin_grants",
            "plugin_publisher_trust",
            "plugin_policy",
            "plugin_settings",
            "plugin_kv",
            "plugin_event_cursors",
            "plugin_dependency_locks",
            "plugin_invocations",
        ] {
            assert!(tables.contains(name), "missing table {name}");
        }

        let allocator: (i64, i64) = connection
            .query_row(
                "SELECT singleton, next_package_generation FROM plugin_profile_state",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let policy: (i64, i64) = connection
            .query_row(
                "SELECT singleton, community_enabled FROM plugin_policy",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(allocator, (1, 1));
        assert_eq!(policy, (1, 0));
        assert_v7_authority(&connection).unwrap();

        // Fresh profiles must not create a pre-migration backup.
        assert!(pre_migration_backups(db.profile_dir()).is_empty());

        let foreign_keys: i64 = connection
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .unwrap();
        assert_eq!(foreign_keys, 1);

        let receipt_columns: HashSet<_> = table_columns(&connection, "operation_receipts")
            .into_iter()
            .collect();
        for required in [
            "operation_id",
            "request_json",
            "response_json",
            "created_at",
            "expires_at",
        ] {
            assert!(
                receipt_columns.contains(required),
                "missing receipt column {required}"
            );
        }

        let undo_columns: HashSet<_> = table_columns(&connection, "operation_undo")
            .into_iter()
            .collect();
        for required in [
            "source_operation_id",
            "source_revision",
            "inverse_json",
            "post_image_json",
            "undone_by_operation_id",
            "undone_at",
        ] {
            assert!(
                undo_columns.contains(required),
                "missing undo column {required}"
            );
        }

        let project_columns: HashSet<_> =
            table_columns(&connection, "projects").into_iter().collect();
        assert!(!project_columns.contains("description"));
        let tag_columns: HashSet<_> = table_columns(&connection, "tags").into_iter().collect();
        assert!(!tag_columns.contains("sort_order"));

        let columns: HashSet<_> = task_columns(&connection).into_iter().collect();
        for required in [
            "id",
            "title",
            "description",
            "due_date",
            "due_time",
            "due_timezone",
            "deadline",
            "status",
            "priority",
            "dread",
            "estimated_minutes",
            "actual_minutes",
            "project_id",
            "section_id",
            "parent_id",
            "sort_order",
            "recurrence_rule",
            "someday",
            "completed_at",
            "cancelled_at",
            "created_at",
            "updated_at",
            "revision",
            "remind_at",
            "recurrence_anchor_day",
            "recurrence_source_id",
            "completion_operation_id",
        ] {
            assert!(columns.contains(required), "missing column {required}");
        }

        let settings_columns: HashSet<_> = table_columns(&connection, "app_settings")
            .into_iter()
            .collect();
        for required in ["key", "value_json", "updated_at"] {
            assert!(
                settings_columns.contains(required),
                "missing app_settings column {required}"
            );
        }

        let app_state_columns: HashSet<_> = table_columns(&connection, "app_state")
            .into_iter()
            .collect();
        assert!(
            app_state_columns.contains("event_epoch"),
            "missing app_state.event_epoch"
        );
        let event_epoch: String = connection
            .query_row(
                "SELECT event_epoch FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!event_epoch.is_empty(), "event_epoch must be generated");
        let settings_json: String = connection
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = 'settings_json'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let settings: junban_domain::AppSettings = serde_json::from_str(&settings_json).unwrap();
        settings.validate().unwrap();
        assert!(!settings.date_time.week_start.as_str().is_empty());
        assert_eq!(settings.planning.capacity_minutes, 480);
        assert_eq!(settings.notifications.volume_percent.get(), 70);
        assert!(
            settings
                .planning
                .nudge_rules
                .iter()
                .find(|rule| rule.kind == junban_domain::NudgeRuleKind::ApproachingDeadline)
                .expect("approaching_deadline")
                .threshold
                .is_none()
        );
        assert_eq!(
            settings.visible_views,
            ["calendar", "completed", "stats", "someday"]
        );
        assert!(!settings.workflow.chords_enabled);
        assert!(!settings.workflow.filters_enabled);

        let occurrence_columns: HashSet<_> = table_columns(&connection, "reminder_occurrences")
            .into_iter()
            .collect();
        for required in [
            "task_id",
            "remind_at",
            "state",
            "claim_term",
            "claim_expires_at",
            "attempts",
            "next_attempt_at",
            "terminal_channel",
            "terminal_error_code",
            "created_at",
            "updated_at",
        ] {
            assert!(
                occurrence_columns.contains(required),
                "missing reminder_occurrences column {required}"
            );
        }

        let lease_columns: HashSet<_> = table_columns(&connection, "reminder_delivery_lease")
            .into_iter()
            .collect();
        for required in ["singleton", "fence_term", "expires_at", "updated_at"] {
            assert!(
                lease_columns.contains(required),
                "missing lease column {required}"
            );
        }

        let block_columns: HashSet<_> = table_columns(&connection, "time_blocks")
            .into_iter()
            .collect();
        for required in [
            "id",
            "task_id",
            "slot_id",
            "title",
            "civil_date",
            "start_time",
            "end_time",
            "timezone",
            "color",
            "locked",
            "recurrence_rule",
            "recurrence_parent_id",
            "created_at",
            "updated_at",
            "revision",
        ] {
            assert!(
                block_columns.contains(required),
                "missing time_blocks column {required}"
            );
        }

        let slot_columns: HashSet<_> = table_columns(&connection, "time_slots")
            .into_iter()
            .collect();
        for required in [
            "id",
            "title",
            "project_id",
            "civil_date",
            "start_time",
            "end_time",
            "timezone",
            "color",
            "recurrence_rule",
            "recurrence_parent_id",
            "created_at",
            "updated_at",
            "revision",
        ] {
            assert!(
                slot_columns.contains(required),
                "missing time_slots column {required}"
            );
        }

        let membership_columns: HashSet<_> = table_columns(&connection, "time_slot_tasks")
            .into_iter()
            .collect();
        for required in ["slot_id", "task_id", "position"] {
            assert!(
                membership_columns.contains(required),
                "missing time_slot_tasks column {required}"
            );
        }

        for table in ["time_blocks", "time_slots"] {
            let sql: String = connection
                .query_row(
                    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(
                sql.contains("CHECK (start_time < end_time)"),
                "{table} missing start_time < end_time check: {sql}"
            );
        }

        // Defense-in-depth: inverted civil times cannot land even via raw SQL.
        let err = connection
            .execute(
                "INSERT INTO time_blocks(
                    id, title, civil_date, start_time, end_time, timezone, locked,
                    created_at, updated_at, revision
                 ) VALUES (
                    'bad-block', 'x', '2026-03-08', '10:00:00', '10:00:00', 'UTC', 0,
                    '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z', 1
                 )",
                [],
            )
            .unwrap_err();
        assert!(
            matches!(
                err,
                rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error {
                        code: rusqlite::ErrorCode::ConstraintViolation,
                        ..
                    },
                    _
                )
            ),
            "expected time_blocks range check, got {err:?}"
        );
        let err = connection
            .execute(
                "INSERT INTO time_slots(
                    id, title, civil_date, start_time, end_time, timezone,
                    created_at, updated_at, revision
                 ) VALUES (
                    'bad-slot', 'x', '2026-03-08', '11:00:00', '09:00:00', 'UTC',
                    '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z', 1
                 )",
                [],
            )
            .unwrap_err();
        assert!(
            matches!(
                err,
                rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error {
                        code: rusqlite::ErrorCode::ConstraintViolation,
                        ..
                    },
                    _
                )
            ),
            "expected time_slots range check, got {err:?}"
        );

        let approval_index_sql: String = connection
            .query_row(
                "SELECT sql FROM sqlite_master
                 WHERE type = 'index' AND name = 'idx_ai_run_state_approval'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            approval_index_sql.contains("approval_id")
                && approval_index_sql.contains("WHERE")
                && approval_index_sql.contains("approval_id IS NOT NULL"),
            "fresh schema v6 must include partial ai_run_state.approval_id index: {approval_index_sql}"
        );
    }

    #[test]
    fn v1_fixture_migrates_and_preserves_task_receipt_activity_event() {
        let db = TestDb::new();
        {
            let mut connection = db.open();
            seed_v1_with_sample_rows(&mut connection);
            assert_eq!(current_version(&connection).unwrap(), 1);
            db.migrate(&mut connection).unwrap();
            assert_eq!(
                current_version(&connection).unwrap(),
                CURRENT_SCHEMA_VERSION
            );
            verify_pre_migration_backup(&only_snapshot(&db, "pre-v1-"), 1).unwrap();

            let title: String = connection
                .query_row(
                    "SELECT title FROM tasks WHERE id = ?1",
                    ["11111111-1111-7111-8111-111111111111"],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(title, "Legacy task");

            let description: String = connection
                .query_row(
                    "SELECT description FROM tasks WHERE id = ?1",
                    ["11111111-1111-7111-8111-111111111111"],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(description, "");

            let someday: i64 = connection
                .query_row(
                    "SELECT someday FROM tasks WHERE id = ?1",
                    ["11111111-1111-7111-8111-111111111111"],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(someday, 0);

            let (request, response, created_at, expires_at): (
                String,
                String,
                Option<String>,
                Option<String>,
            ) = connection
                .query_row(
                    "SELECT request_json, response_json, created_at, expires_at
                     FROM operation_receipts WHERE operation_id = ?1",
                    ["22222222-2222-7222-8222-222222222222"],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .unwrap();
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&request).unwrap()["op"],
                "create_task"
            );
            let response: CommittedMutation = serde_json::from_str(&response).unwrap();
            assert_eq!(response.event.revision, 1);
            assert_eq!(response.task().unwrap().title.as_str(), "Legacy task");
            assert_eq!(created_at, None);
            assert_eq!(expires_at, None);

            let undo_rows: i64 = connection
                .query_row("SELECT COUNT(*) FROM operation_undo", [], |row| row.get(0))
                .unwrap();
            assert_eq!(undo_rows, 0);

            let (summary_kind, summary_subject): (String, String) = connection
                .query_row(
                    "SELECT kind, subject_id FROM activity WHERE revision = 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert_eq!(summary_kind, "task.created");
            assert_eq!(summary_subject, "11111111-1111-7111-8111-111111111111");

            let (activity_action, activity_operation): (String, String) = connection
                .query_row(
                    "SELECT action, operation_id FROM task_activity WHERE revision = 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert_eq!(activity_action, "created");
            assert_eq!(activity_operation, "22222222-2222-7222-8222-222222222222");

            let (event_type, event_json): (String, String) = connection
                .query_row(
                    "SELECT event_type, event_json FROM events WHERE revision = 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert_eq!(event_type, "task.created");
            assert!(event_json.contains("task.created"));
            assert!(event_json.contains("11111111-1111-7111-8111-111111111111"));

            let revision: i64 = connection
                .query_row(
                    "SELECT global_revision FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(revision, 1);
        }
    }

    #[test]
    fn failed_v2_rolls_back_to_usable_v1_and_retry_succeeds() {
        let db = TestDb::new();
        let mut connection = db.open();
        seed_v1_with_sample_rows(&mut connection);

        // Collision with a table created after the tasks rebuild.
        connection
            .execute_batch("CREATE TABLE comments (id TEXT PRIMARY KEY);")
            .unwrap();

        let err = db.migrate(&mut connection).unwrap_err();
        assert!(
            err.to_string().contains("comments")
                || matches!(err, rusqlite::Error::SqliteFailure(..)),
            "unexpected error: {err}"
        );

        assert_eq!(current_version(&connection).unwrap(), 1);
        assert_eq!(
            task_columns(&connection),
            vec![
                "id".to_owned(),
                "title".to_owned(),
                "due_date".to_owned(),
                "status".to_owned(),
                "completed_at".to_owned(),
                "created_at".to_owned(),
                "updated_at".to_owned(),
                "revision".to_owned(),
            ]
        );
        let title: String = connection
            .query_row(
                "SELECT title FROM tasks WHERE id = ?1",
                ["11111111-1111-7111-8111-111111111111"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(title, "Legacy task");
        assert!(!table_names(&connection).contains("projects"));
        assert!(!table_names(&connection).contains("operation_undo"));
        // Receipt body survives the failed attempt unchanged.
        let receipt_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM operation_receipts", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(receipt_count, 1);

        connection.execute_batch("DROP TABLE comments;").unwrap();
        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );
        assert!(table_names(&connection).contains("projects"));
        assert!(table_names(&connection).contains("operation_undo"));
        assert!(table_names(&connection).contains("app_settings"));
        let title: String = connection
            .query_row(
                "SELECT title FROM tasks WHERE id = ?1",
                ["11111111-1111-7111-8111-111111111111"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(title, "Legacy task");
        let response: String = connection
            .query_row(
                "SELECT response_json FROM operation_receipts WHERE operation_id = ?1",
                ["22222222-2222-7222-8222-222222222222"],
                |row| row.get(0),
            )
            .unwrap();
        let response: CommittedMutation = serde_json::from_str(&response).unwrap();
        assert_eq!(response.event.revision, 1);
        assert_eq!(response.task().unwrap().title.as_str(), "Legacy task");
    }

    #[test]
    fn v2_fixture_migrates_to_v4_with_verified_private_backup() {
        let db = TestDb::new();
        let mut connection = db.open();
        seed_v2_with_sample_rows(&mut connection);
        assert_eq!(current_version(&connection).unwrap(), 2);

        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );

        let title: String = connection
            .query_row(
                "SELECT title FROM tasks WHERE id = ?1",
                ["11111111-1111-7111-8111-111111111111"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(title, "Legacy task");

        let (remind_at, anchor, source, completion_op): (
            Option<String>,
            Option<i64>,
            Option<String>,
            Option<String>,
        ) = connection
            .query_row(
                "SELECT remind_at, recurrence_anchor_day, recurrence_source_id,
                        completion_operation_id
                 FROM tasks WHERE id = ?1",
                ["11111111-1111-7111-8111-111111111111"],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(remind_at, None);
        assert_eq!(anchor, None);
        assert_eq!(source, None);
        assert_eq!(completion_op, None);

        let backups = pre_migration_backups(db.profile_dir());
        assert_eq!(backups.len(), 1);
        let backup_path = &backups[0];
        let name = backup_path.file_name().unwrap().to_str().unwrap();
        assert!(name.starts_with(PRE_V2_BACKUP_PREFIX));
        assert!(name.ends_with(PRE_V2_BACKUP_SUFFIX));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file_mode = fs::metadata(backup_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(file_mode, 0o600);
            let dir_mode = fs::metadata(backup_path.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(dir_mode, 0o700);
        }

        // Backup reopens read-only as schema v2 with a clean integrity check.
        verify_pre_v2_backup(backup_path).unwrap();
        let backup = open_readonly(backup_path).unwrap();
        let backup_title: String = backup
            .query_row(
                "SELECT title FROM tasks WHERE id = ?1",
                ["11111111-1111-7111-8111-111111111111"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(backup_title, "Legacy task");
        assert!(!table_names(&backup).contains("app_settings"));
        assert!(!task_columns(&backup).contains(&"remind_at".to_owned()));
    }

    #[test]
    fn v3_cancellation_transition_backfills_and_migration_retries_safely() {
        let db = TestDb::new();
        let mut connection = db.open();
        seed_v3_with_sample_rows(&mut connection);
        connection
            .execute_batch(
                "
INSERT INTO tasks(id, title, status, created_at, updated_at, revision)
VALUES (
    '33333333-3333-7333-8333-333333333333',
    'Cancelled task',
    'cancelled',
    '2026-03-01T12:00:00Z',
    '2026-03-08T12:00:00Z',
    3
);
INSERT INTO task_activity(
    revision, sequence, operation_id, task_id, action, field, old_value, new_value, created_at
) VALUES
    (2, 0, '22222222-2222-7222-8222-222222222222',
     '33333333-3333-7333-8333-333333333333', 'cancelled', 'status', 'pending', 'cancelled',
     '2026-03-07T23:59:59Z'),
    (3, 0, '44444444-4444-7444-8444-444444444444',
     '33333333-3333-7333-8333-333333333333', 'updated', 'title', 'Cancelled task', 'Edited',
     '2026-03-08T12:00:00Z');
",
            )
            .unwrap();

        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );
        let cancelled_at: Option<String> = connection
            .query_row(
                "SELECT cancelled_at FROM tasks WHERE id = '33333333-3333-7333-8333-333333333333'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cancelled_at.as_deref(), Some("2026-03-07T23:59:59Z"));

        // An exact open/retry must leave the already-backfilled value intact.
        db.migrate(&mut connection).unwrap();
        let retried: Option<String> = connection
            .query_row(
                "SELECT cancelled_at FROM tasks WHERE id = '33333333-3333-7333-8333-333333333333'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retried, cancelled_at);
    }

    #[test]
    fn v3_cancellation_undo_snapshot_reconciles_with_live_backfill() {
        let db = TestDb::new();
        let mut connection = db.open();
        seed_v3_with_sample_rows(&mut connection);
        let task_id = TaskId::parse("55555555-5555-7555-8555-555555555555").unwrap();
        let source_operation_id =
            OperationId::parse("33333333-3333-7333-8333-333333333333").unwrap();
        let undo_operation_id = OperationId::parse("44444444-4444-7444-8444-444444444444").unwrap();
        let redo_operation_id = OperationId::parse("66666666-6666-7666-8666-666666666666").unwrap();
        let before = v3_task_snapshot(
            &task_id.to_string(),
            "Cancelled task",
            TaskStatus::Pending,
            "2026-03-01T12:00:00Z",
            2,
        );
        let after = v3_task_snapshot(
            &task_id.to_string(),
            "Cancelled task",
            TaskStatus::Cancelled,
            "2026-03-07T23:59:59Z",
            3,
        );
        insert_v3_task(&connection, &after);
        connection
            .execute(
                "INSERT INTO task_activity(
                    revision, sequence, operation_id, task_id, action, field,
                    old_value, new_value, created_at
                 ) VALUES (3, 0, ?1, ?2, 'cancelled', 'status', 'pending', 'cancelled', ?3)",
                rusqlite::params![
                    source_operation_id.to_string(),
                    task_id.to_string(),
                    "2026-03-07T23:59:59Z",
                ],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE app_state SET global_revision = 3 WHERE singleton = 1",
                [],
            )
            .unwrap();
        let inverse = restore_tasks_inverse(vec![before], Vec::new());
        let post = post_from_tasks([after]);
        insert_v3_undo(&connection, source_operation_id, 3, &inverse, &post);

        db.migrate(&mut connection).unwrap();

        let (request_json, response_json, post_image_json): (String, String, String) = connection
            .query_row(
                "SELECT r.request_json, r.response_json, u.post_image_json
                 FROM operation_receipts r
                 JOIN operation_undo u ON u.source_operation_id = r.operation_id
                 WHERE r.operation_id = ?1",
                [source_operation_id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(request_json, "{\"op\":\"legacy\"}");
        assert_eq!(response_json, "{\"legacy\":true}");
        let migrated_post: PostImage = serde_json::from_str(&post_image_json).unwrap();
        assert_eq!(
            migrated_post.tasks[&task_id.to_string()]
                .cancelled_at
                .unwrap()
                .to_string(),
            "2026-03-07T23:59:59Z"
        );

        let undone = crate::undo_ops::undo(
            &mut connection,
            source_operation_id,
            undo_operation_id,
            "2026-03-12T12:00:00Z".parse().unwrap(),
        )
        .unwrap();
        assert_eq!(
            load_task(&mut connection, task_id).status,
            TaskStatus::Pending
        );
        let replay = crate::undo_ops::undo(
            &mut connection,
            source_operation_id,
            undo_operation_id,
            "2026-03-13T12:00:00Z".parse().unwrap(),
        )
        .unwrap();
        assert_eq!(replay, undone);

        crate::undo_ops::undo(
            &mut connection,
            undo_operation_id,
            redo_operation_id,
            "2026-03-14T12:00:00Z".parse().unwrap(),
        )
        .unwrap();
        let redone = load_task(&mut connection, task_id);
        assert_eq!(redone.status, TaskStatus::Cancelled);
        assert_eq!(
            redone.cancelled_at.unwrap().to_string(),
            "2026-03-07T23:59:59Z"
        );
    }

    #[test]
    fn v3_reopen_undo_restores_cancellation_to_its_original_week() {
        let db = TestDb::new();
        let mut connection = db.open();
        seed_v3_with_sample_rows(&mut connection);
        let task_id = TaskId::parse("55555555-5555-7555-8555-555555555555").unwrap();
        let source_operation_id =
            OperationId::parse("33333333-3333-7333-8333-333333333333").unwrap();
        let undo_operation_id = OperationId::parse("44444444-4444-7444-8444-444444444444").unwrap();
        let cancelled = v3_task_snapshot(
            &task_id.to_string(),
            "Edited while cancelled",
            TaskStatus::Cancelled,
            "2026-03-10T12:00:00Z",
            3,
        );
        let reopened = v3_task_snapshot(
            &task_id.to_string(),
            "Edited while cancelled",
            TaskStatus::Pending,
            "2026-03-16T12:00:00Z",
            4,
        );
        insert_v3_task(&connection, &reopened);
        connection
            .execute_batch(&format!(
                "INSERT INTO task_activity(
                    revision, sequence, operation_id, task_id, action, field,
                    old_value, new_value, created_at
                 ) VALUES
                    (2, 0, '77777777-7777-7777-8777-777777777777', '{task_id}',
                     'cancelled', 'status', 'pending', 'cancelled', '2026-03-09T12:00:00Z'),
                    (3, 0, '88888888-8888-7888-8888-888888888888', '{task_id}',
                     'updated', 'title', 'Cancelled task', 'Edited while cancelled',
                     '2026-03-10T12:00:00Z'),
                    (4, 0, '{source_operation_id}', '{task_id}',
                     'reopened', 'status', 'cancelled', 'pending', '2026-03-16T12:00:00Z');
                 UPDATE app_state SET global_revision = 4 WHERE singleton = 1;"
            ))
            .unwrap();
        let inverse = restore_tasks_inverse(vec![cancelled], Vec::new());
        let post = post_from_tasks([reopened]);
        insert_v3_undo(&connection, source_operation_id, 4, &inverse, &post);

        db.migrate(&mut connection).unwrap();
        crate::undo_ops::undo(
            &mut connection,
            source_operation_id,
            undo_operation_id,
            "2026-03-17T12:00:00Z".parse().unwrap(),
        )
        .unwrap();

        let restored = load_task(&mut connection, task_id);
        assert_eq!(restored.status, TaskStatus::Cancelled);
        assert_eq!(
            restored.cancelled_at.unwrap().to_string(),
            "2026-03-09T12:00:00Z"
        );
        let correct_week = weekly_review_summary(
            std::slice::from_ref(&restored),
            &[],
            "2026-03-18".parse().unwrap(),
            WeekStart::Sunday,
            &TimeZone::UTC,
        )
        .unwrap();
        assert_eq!(correct_week.cancelled_count, 1);
        let following_week = weekly_review_summary(
            &[restored],
            &[],
            "2026-03-25".parse().unwrap(),
            WeekStart::Sunday,
            &TimeZone::UTC,
        )
        .unwrap();
        assert_eq!(following_week.cancelled_count, 0);
    }

    #[test]
    fn multiple_v3_undo_rows_reconcile_across_rollback_retry_and_rerun() {
        let db = TestDb::new();
        let mut connection = db.open();
        seed_v3_with_sample_rows(&mut connection);
        let task_id = TaskId::parse("55555555-5555-7555-8555-555555555555").unwrap();
        let source_operation_ids = [
            OperationId::parse("20000000-0000-7000-8000-000000000001").unwrap(),
            OperationId::parse("30000000-0000-7000-8000-000000000002").unwrap(),
            OperationId::parse("40000000-0000-7000-8000-000000000003").unwrap(),
        ];
        let cancelled = v3_task_snapshot(
            &task_id.to_string(),
            "Cancelled task",
            TaskStatus::Cancelled,
            "2026-03-08T12:00:00Z",
            2,
        );
        insert_v3_task(&connection, &cancelled);
        connection
            .execute_batch(&format!(
                "INSERT INTO task_activity(
                    revision, sequence, operation_id, task_id, action, field,
                    old_value, new_value, created_at
                 ) VALUES (2, 0, '{}', '{task_id}',
                           'cancelled', 'status', 'pending', 'cancelled',
                           '2026-03-08T12:00:00Z');
                 UPDATE app_state SET global_revision = 4 WHERE singleton = 1;",
                source_operation_ids[0]
            ))
            .unwrap();

        let mut original_payloads = Vec::new();
        for (index, source_operation_id) in source_operation_ids.iter().copied().enumerate() {
            let revision = u64::try_from(index).unwrap() + 2;
            let inverse = restore_tasks_inverse(
                vec![v3_task_snapshot(
                    &task_id.to_string(),
                    "Cancelled task",
                    TaskStatus::Pending,
                    "2026-03-01T12:00:00Z",
                    revision - 1,
                )],
                Vec::new(),
            );
            let mut post_task = cancelled.clone();
            post_task.revision = revision;
            let post = post_from_tasks([post_task]);
            let payloads =
                insert_v3_undo(&connection, source_operation_id, revision, &inverse, &post);
            original_payloads.push((source_operation_id.to_string(), payloads));
        }
        connection
            .execute_batch(&format!(
                "CREATE TRIGGER fail_last_undo_reconciliation
                 BEFORE UPDATE ON operation_undo
                 WHEN OLD.source_operation_id = '{}'
                 BEGIN
                     SELECT RAISE(ABORT, 'injected final undo reconciliation failure');
                 END;",
                source_operation_ids[2]
            ))
            .unwrap();

        let error = db.migrate(&mut connection).unwrap_err().to_string();
        assert!(error.contains("injected final undo reconciliation failure"));
        assert_eq!(current_version(&connection).unwrap(), 3);
        assert!(!task_columns(&connection).contains(&"cancelled_at".to_owned()));
        for (source_operation_id, original) in &original_payloads {
            let rolled_back: (String, String) = connection
                .query_row(
                    "SELECT inverse_json, post_image_json FROM operation_undo
                     WHERE source_operation_id = ?1",
                    [source_operation_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert_eq!(&rolled_back, original);
        }

        connection
            .execute_batch("DROP TRIGGER fail_last_undo_reconciliation;")
            .unwrap();
        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );

        let mut migrated_rows = Vec::new();
        for (source_operation_id, original) in &original_payloads {
            let migrated: (String, String, String, String) = connection
                .query_row(
                    "SELECT r.request_json, r.response_json, u.inverse_json, u.post_image_json
                     FROM operation_receipts r
                     JOIN operation_undo u ON u.source_operation_id = r.operation_id
                     WHERE r.operation_id = ?1",
                    [source_operation_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .unwrap();
            assert_eq!(migrated.0, "{\"op\":\"legacy\"}");
            assert_eq!(migrated.1, "{\"legacy\":true}");
            assert_ne!(migrated.3, original.1);
            let post: PostImage = serde_json::from_str(&migrated.3).unwrap();
            assert_eq!(
                post.tasks[&task_id.to_string()]
                    .cancelled_at
                    .unwrap()
                    .to_string(),
                "2026-03-08T12:00:00Z"
            );
            migrated_rows.push(migrated);
        }

        db.migrate(&mut connection).unwrap();
        for ((source_operation_id, _), migrated) in original_payloads.iter().zip(migrated_rows) {
            let rerun: (String, String, String, String) = connection
                .query_row(
                    "SELECT r.request_json, r.response_json, u.inverse_json, u.post_image_json
                     FROM operation_receipts r
                     JOIN operation_undo u ON u.source_operation_id = r.operation_id
                     WHERE r.operation_id = ?1",
                    [source_operation_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .unwrap();
            assert_eq!(rerun, migrated);
        }
    }

    #[test]
    fn failed_v4_rolls_back_and_retry_succeeds() {
        let db = TestDb::new();
        let mut connection = db.open();
        seed_v3_with_sample_rows(&mut connection);
        connection
            .execute_batch(
                "
UPDATE tasks
SET status = 'cancelled', updated_at = '2026-03-08T12:00:00Z'
WHERE id = '11111111-1111-7111-8111-111111111111';
CREATE TRIGGER fail_cancel_backfill BEFORE UPDATE ON tasks
BEGIN
    SELECT RAISE(ABORT, 'injected cancellation backfill failure');
END;
",
            )
            .unwrap();

        let error = db.migrate(&mut connection).unwrap_err().to_string();
        assert!(error.contains("injected cancellation backfill failure"));
        assert_eq!(current_version(&connection).unwrap(), 3);
        assert!(!task_columns(&connection).contains(&"cancelled_at".to_owned()));

        connection
            .execute_batch("DROP TRIGGER fail_cancel_backfill;")
            .unwrap();
        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );
        let cancelled_at: Option<String> = connection
            .query_row(
                "SELECT cancelled_at FROM tasks WHERE id = '11111111-1111-7111-8111-111111111111'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cancelled_at.as_deref(), Some("2026-03-08T12:00:00Z"));
    }

    #[test]
    fn failed_v3_rolls_back_keeps_backup_and_retry_succeeds() {
        let db = TestDb::new();
        let mut connection = db.open();
        seed_v2_with_sample_rows(&mut connection);

        // Collision with a v3 table created after the tasks ALTER statements.
        connection
            .execute_batch("CREATE TABLE app_settings (key TEXT PRIMARY KEY);")
            .unwrap();

        let err = db.migrate(&mut connection).unwrap_err();
        assert!(
            err.to_string().contains("app_settings")
                || matches!(err, rusqlite::Error::SqliteFailure(..)),
            "unexpected error: {err}"
        );

        // v2 remains authoritative.
        assert_eq!(current_version(&connection).unwrap(), 2);
        assert!(!task_columns(&connection).contains(&"remind_at".to_owned()));
        assert!(!table_names(&connection).contains("reminder_occurrences"));

        // Verified backup is retained for recovery; prune does not run on failure.
        let backups = pre_migration_backups(db.profile_dir());
        assert_eq!(backups.len(), 1);
        verify_pre_v2_backup(&backups[0]).unwrap();

        let title: String = connection
            .query_row(
                "SELECT title FROM tasks WHERE id = ?1",
                ["11111111-1111-7111-8111-111111111111"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(title, "Legacy task");

        connection
            .execute_batch("DROP TABLE app_settings;")
            .unwrap();
        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );
        assert!(table_names(&connection).contains("app_settings"));
        assert!(table_names(&connection).contains("time_slot_tasks"));
        assert!(task_columns(&connection).contains(&"completion_operation_id".to_owned()));

        // Exact retry leaves usable backups (at least the successful attempt's snapshot).
        let backups_after = pre_migration_backups(db.profile_dir());
        assert!(!backups_after.is_empty());
        assert!(backups_after.len() <= PRE_MIGRATION_BACKUP_RETAIN);
        for path in &backups_after {
            verify_pre_v2_backup(path).unwrap();
        }
    }

    #[test]
    fn pre_migration_backup_retention_keeps_newest_three() {
        let db = TestDb::new();
        let mut connection = db.open();
        seed_v2_with_sample_rows(&mut connection);

        let backup_dir = db.profile_dir().join(PRE_MIGRATION_BACKUP_DIR);
        crate::ensure_private_dir(&db.profile_dir().join("backups")).unwrap();
        crate::ensure_private_dir(&backup_dir).unwrap();

        // Four older verified-looking names; contents need not be valid — only the
        // migration-created backup is re-verified before prune runs.
        for stamp in [
            "2020-01-01T00-00-00Z",
            "2020-01-02T00-00-00Z",
            "2020-01-03T00-00-00Z",
            "2020-01-04T00-00-00Z",
        ] {
            let path = backup_dir.join(format!(
                "{PRE_V2_BACKUP_PREFIX}{stamp}{PRE_V2_BACKUP_SUFFIX}"
            ));
            fs::write(&path, b"stale-pre-migration-placeholder").unwrap();
            crate::set_private_file_permissions(&path).unwrap();
        }
        assert_eq!(pre_migration_backups(db.profile_dir()).len(), 4);

        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );

        let mut remaining = pre_migration_backups(db.profile_dir());
        remaining.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
        assert_eq!(remaining.len(), PRE_MIGRATION_BACKUP_RETAIN);

        // Newest three by filename: the fresh backup plus Jan 4 and Jan 3.
        let names: Vec<_> = remaining
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert!(names[0].starts_with(PRE_V2_BACKUP_PREFIX));
        assert!(!names.iter().any(|n| n.contains("2020-01-01")));
        assert!(!names.iter().any(|n| n.contains("2020-01-02")));
        assert!(names.iter().any(|n| n.contains("2020-01-03")));
        assert!(names.iter().any(|n| n.contains("2020-01-04")));

        // The migration-created backup is still a true verified v2 snapshot.
        let fresh = remaining
            .iter()
            .find(|p| {
                !p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .contains("2020-01-")
            })
            .expect("fresh pre-v2 backup");
        verify_pre_v2_backup(fresh).unwrap();
    }

    #[test]
    fn reopening_a_profile_never_rewrites_its_stored_settings() {
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();
        // What a profile stored before new profiles started simpler.
        let everything = junban_domain::AppSettings::everything_enabled();
        let before = serde_json::to_string(&everything).unwrap();
        connection
            .execute(
                "UPDATE app_settings SET value_json = ?1 WHERE key = 'settings_json'",
                [&before],
            )
            .unwrap();

        db.migrate(&mut connection).unwrap();

        let after: String = connection
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = 'settings_json'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(after, before);
        assert_eq!(
            crate::settings_ops::get_settings(&connection).unwrap(),
            everything
        );
    }

    #[test]
    fn migrate_v4_to_v5_preserves_legacy_temporal_settings_and_stamps_epoch() {
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );

        // Rewrite the profile back to a Phase 3/v4 settings shape, then re-run migrate.
        drop_v7_schema(&connection);
        connection
            .execute_batch(
                r#"
DELETE FROM schema_migrations WHERE version >= 5;
DROP TABLE IF EXISTS ai_run_state;
DROP TABLE IF EXISTS ai_tool_approvals;
DROP TABLE IF EXISTS ai_session_memories;
DROP TABLE IF EXISTS ai_messages;
DROP TABLE IF EXISTS ai_memories;
DROP TABLE IF EXISTS ai_sessions;
DROP TABLE IF EXISTS ai_quota;
DELETE FROM app_settings;
DROP TABLE app_settings;
CREATE TABLE app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (key IN (
        'notification_channels',
        'reminder_defaults',
        'capacity',
        'work_hours',
        'week_start',
        'nudge_rules'
    ))
);
ALTER TABLE app_state DROP COLUMN event_epoch;
INSERT INTO app_settings(key, value_json, updated_at) VALUES
    ('week_start', '"monday"', '2026-07-28T12:00:00Z'),
    ('capacity', '240', '2026-07-28T12:00:00Z');
"#,
            )
            .unwrap();
        assert_eq!(current_version(&connection).unwrap(), 4);

        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );

        let epoch: String = connection
            .query_row(
                "SELECT event_epoch FROM app_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!epoch.is_empty());

        let settings_json: String = connection
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = 'settings_json'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let settings: junban_domain::AppSettings = serde_json::from_str(&settings_json).unwrap();
        assert_eq!(
            settings.date_time.week_start,
            junban_domain::WeekStart::Monday
        );
        assert_eq!(settings.planning.capacity_minutes, 240);
        // An upgraded profile keeps every view, chord, filter and nudge it had.
        let mut expected = junban_domain::AppSettings::everything_enabled();
        expected.date_time.week_start = junban_domain::WeekStart::Monday;
        expected.planning.capacity_minutes = 240;
        assert_eq!(settings, expected);
        assert_eq!(settings.notifications.volume_percent.get(), 70);
        assert_eq!(settings.appearance.theme, junban_domain::Theme::Light);
        assert_eq!(settings.appearance.accent.as_str(), "#3b82f6");
        assert_eq!(
            settings.appearance.density,
            junban_domain::Density::Comfortable
        );
        assert_eq!(
            settings.appearance.font_family,
            junban_domain::FontFamily::Outfit
        );
        assert_eq!(
            settings.date_time.date_format,
            junban_domain::DateFormat::Short
        );
        assert_eq!(
            settings.date_time.time_format,
            junban_domain::TimeFormat::H24
        );
        assert_eq!(
            settings.task_defaults.default_view,
            junban_domain::TaskViewPreset::Today
        );
        assert!(settings.task_defaults.confirm_before_delete);
        assert_eq!(
            settings.keyboard_shortcuts.len(),
            junban_domain::KEYBOARD_SHORTCUT_ACTIONS.len()
        );
        assert!(!settings.ai.enabled);
        assert!(!settings.voice.cloud_speech_enabled);
        assert!(settings.ai.credential_id.is_none());
        let count: i64 = connection
            .query_row("SELECT COUNT(*) FROM app_settings", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        let ai_tables: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name LIKE 'ai_%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(ai_tables >= 7);
    }

    #[test]
    fn migrate_v5_to_v6_is_idempotent_and_preserves_settings() {
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );

        // Roll back only the v6 marker and AI tables, keep v5 settings blob.
        drop_v7_schema(&connection);
        let settings_json: String = connection
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = 'settings_json'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let mut settings: junban_domain::AppSettings =
            serde_json::from_str(&settings_json).unwrap();
        settings.planning.capacity_minutes = 300;
        // Simulate a hostile pre-v6 snapshot that somehow carried bindings.
        settings.ai.enabled = true;
        settings.ai.provider = Some(junban_domain::AiProviderPreset::OpenAi);
        settings.ai.credential_id = Some(junban_domain::AiCredentialId::new());
        let hostile = serde_json::to_string(&settings).unwrap();
        connection
            .execute_batch(
                r#"
DELETE FROM schema_migrations WHERE version = 6;
DROP TABLE IF EXISTS ai_run_state;
DROP TABLE IF EXISTS ai_tool_approvals;
DROP TABLE IF EXISTS ai_session_memories;
DROP TABLE IF EXISTS ai_messages;
DROP TABLE IF EXISTS ai_memories;
DROP TABLE IF EXISTS ai_sessions;
DROP TABLE IF EXISTS ai_quota;
"#,
            )
            .unwrap();
        connection
            .execute(
                "UPDATE app_settings SET value_json = ?1 WHERE key = 'settings_json'",
                [&hostile],
            )
            .unwrap();
        assert_eq!(current_version(&connection).unwrap(), 5);

        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );
        // Failed migration rollback: force a mid-migration failure path by retrying.
        db.migrate(&mut connection).unwrap();
        assert_eq!(
            current_version(&connection).unwrap(),
            CURRENT_SCHEMA_VERSION
        );

        let settings_json: String = connection
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = 'settings_json'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let settings: junban_domain::AppSettings = serde_json::from_str(&settings_json).unwrap();
        assert_eq!(settings.planning.capacity_minutes, 300);
        assert!(!settings.ai.enabled);
        assert!(settings.ai.credential_id.is_none());
        assert_eq!(
            settings.ai.provider,
            Some(junban_domain::AiProviderPreset::OpenAi)
        );

        let approval_index_sql: String = connection
            .query_row(
                "SELECT sql FROM sqlite_master
                 WHERE type = 'index' AND name = 'idx_ai_run_state_approval'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            approval_index_sql.contains("approval_id")
                && approval_index_sql.contains("WHERE")
                && approval_index_sql.contains("approval_id IS NOT NULL"),
            "v5→v6 must create partial ai_run_state.approval_id index: {approval_index_sql}"
        );
        let assistant_not_null: i64 = connection
            .query_row(
                "SELECT \"notnull\" FROM pragma_table_info('ai_run_state')
                 WHERE name = 'assistant_message_id'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(assistant_not_null, 1);
        let run_schema: String = connection
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ai_run_state'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(run_schema.contains("assistant_message_id TEXT NOT NULL UNIQUE"));
    }

    #[test]
    fn schema_v5_enforces_lineage_settings_and_membership_uniqueness() {
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();

        connection
            .execute(
                "INSERT INTO tasks(
                    id, title, status, completed_at, created_at, updated_at, revision
                ) VALUES (
                    'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
                    'Source',
                    'completed',
                    '2026-07-28T12:00:00Z',
                    '2026-07-28T12:00:00Z',
                    '2026-07-28T12:00:00Z',
                    1
                )",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO tasks(
                    id, title, status, recurrence_source_id, recurrence_anchor_day,
                    created_at, updated_at, revision
                ) VALUES (
                    'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb',
                    'Child',
                    'pending',
                    'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
                    31,
                    '2026-07-28T12:00:00Z',
                    '2026-07-28T12:00:00Z',
                    1
                )",
                [],
            )
            .unwrap();

        let duplicate_lineage = connection.execute(
            "INSERT INTO tasks(
                id, title, status, recurrence_source_id,
                created_at, updated_at, revision
            ) VALUES (
                'cccccccc-cccc-7ccc-8ccc-cccccccccccc',
                'Twin',
                'pending',
                'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
                '2026-07-28T12:00:00Z',
                '2026-07-28T12:00:00Z',
                1
            )",
            [],
        );
        assert!(duplicate_lineage.is_err());

        let bad_anchor = connection.execute(
            "UPDATE tasks SET recurrence_anchor_day = 32
             WHERE id = 'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb'",
            [],
        );
        assert!(bad_anchor.is_err());

        // v5 drops the Phase 3 key allowlist; arbitrary keys are storage-legal.
        connection
            .execute(
                "INSERT INTO app_settings(key, value_json, updated_at)
                 VALUES ('theme', '{}', '2026-07-28T12:00:00Z')",
                [],
            )
            .unwrap();

        connection
            .execute(
                "INSERT INTO app_settings(key, value_json, updated_at)
                 VALUES ('week_start', '{\"day\":\"monday\"}', '2026-07-28T12:00:00Z')",
                [],
            )
            .unwrap();

        let settings_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM app_settings WHERE key = 'settings_json'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(settings_count, 1);

        connection
            .execute(
                "INSERT INTO time_slots(
                    id, title, civil_date, start_time, end_time, timezone,
                    created_at, updated_at, revision
                ) VALUES (
                    'slot-1', 'Morning', '2026-07-28', '09:00:00', '11:00:00', 'UTC',
                    '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z', 1
                )",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO time_slot_tasks(slot_id, task_id, position)
                 VALUES ('slot-1', 'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb', 0)",
                [],
            )
            .unwrap();
        let duplicate_membership = connection.execute(
            "INSERT INTO time_slot_tasks(slot_id, task_id, position)
             VALUES ('slot-1', 'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb', 1)",
            [],
        );
        assert!(duplicate_membership.is_err());
        let duplicate_position = connection.execute(
            "INSERT INTO time_slot_tasks(slot_id, task_id, position)
             VALUES ('slot-1', 'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa', 0)",
            [],
        );
        assert!(duplicate_position.is_err());

        let bad_channel = connection.execute(
            "INSERT INTO reminder_occurrences(
                task_id, remind_at, state, terminal_channel, created_at, updated_at
             ) VALUES (
                'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb',
                '2026-07-28T13:00:00Z',
                'delivered',
                'email',
                '2026-07-28T12:00:00Z',
                '2026-07-28T12:00:00Z'
             )",
            [],
        );
        assert!(bad_channel.is_err());

        connection
            .execute(
                "INSERT INTO reminder_delivery_lease(
                    singleton, fence_term, expires_at, updated_at
                 ) VALUES (
                    1, 'fence-1', '2026-07-28T12:01:30Z', '2026-07-28T12:00:00Z'
                 )",
                [],
            )
            .unwrap();
        let second_lease = connection.execute(
            "INSERT INTO reminder_delivery_lease(
                singleton, fence_term, expires_at, updated_at
             ) VALUES (
                2, 'fence-2', '2026-07-28T12:01:30Z', '2026-07-28T12:00:00Z'
             )",
            [],
        );
        assert!(second_lease.is_err());
    }

    #[test]
    fn schema_rejects_self_parent_self_relation_bounds_and_due_pair() {
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();

        connection
            .execute(
                "INSERT INTO tasks(
                    id, title, status, created_at, updated_at, revision
                ) VALUES (
                    'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
                    'Root',
                    'pending',
                    '2026-07-28T12:00:00Z',
                    '2026-07-28T12:00:00Z',
                    1
                )",
                [],
            )
            .unwrap();

        let self_parent = connection.execute(
            "INSERT INTO tasks(
                id, title, status, parent_id, created_at, updated_at, revision
            ) VALUES (
                'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb',
                'Bad parent',
                'pending',
                'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb',
                '2026-07-28T12:00:00Z',
                '2026-07-28T12:00:00Z',
                1
            )",
            [],
        );
        assert!(self_parent.is_err());

        let self_relation = connection.execute(
            "INSERT INTO task_relations(from_task_id, to_task_id, kind)
             VALUES (
                'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
                'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
                'blocks'
             )",
            [],
        );
        assert!(self_relation.is_err());

        let bad_priority = connection.execute(
            "UPDATE tasks SET priority = 5 WHERE id = ?1",
            ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
        );
        assert!(bad_priority.is_err());

        let bad_dread = connection.execute(
            "UPDATE tasks SET dread = 6 WHERE id = ?1",
            ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
        );
        assert!(bad_dread.is_err());

        let bad_estimated = connection.execute(
            "UPDATE tasks SET estimated_minutes = 0 WHERE id = ?1",
            ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
        );
        assert!(bad_estimated.is_err());

        let bad_actual = connection.execute(
            "UPDATE tasks SET actual_minutes = -1 WHERE id = ?1",
            ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
        );
        assert!(bad_actual.is_err());

        let bad_status = connection.execute(
            "UPDATE tasks SET status = 'archived' WHERE id = ?1",
            ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
        );
        assert!(bad_status.is_err());

        let completed_without_timestamp = connection.execute(
            "UPDATE tasks SET status = 'completed' WHERE id = ?1",
            ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
        );
        assert!(completed_without_timestamp.is_err());

        let pending_with_timestamp = connection.execute(
            "UPDATE tasks SET completed_at = '2026-07-28T12:00:00Z' WHERE id = ?1",
            ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
        );
        assert!(pending_with_timestamp.is_err());

        let due_time_without_date = connection.execute(
            "UPDATE tasks SET due_time = '09:00:00', due_timezone = 'UTC' WHERE id = ?1",
            ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
        );
        assert!(due_time_without_date.is_err());

        let due_time_without_zone = connection.execute(
            "UPDATE tasks SET due_date = '2026-07-28', due_time = '09:00:00' WHERE id = ?1",
            ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
        );
        assert!(due_time_without_zone.is_err());

        connection
            .execute(
                "UPDATE tasks
                 SET due_date = '2026-07-28', due_time = '09:00:00', due_timezone = 'UTC'
                 WHERE id = ?1",
                ["aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa"],
            )
            .unwrap();

        connection
            .execute(
                "INSERT INTO tags(id, name, name_normalized, color, created_at, updated_at)
                 VALUES (
                    'cccccccc-cccc-7ccc-8ccc-cccccccccccc',
                    'Work',
                    'work',
                    '#112233',
                    '2026-07-28T12:00:00Z',
                    '2026-07-28T12:00:00Z'
                 )",
                [],
            )
            .unwrap();
        let duplicate_normalized = connection.execute(
            "INSERT INTO tags(id, name, name_normalized, color, created_at, updated_at)
             VALUES (
                'dddddddd-dddd-7ddd-8ddd-dddddddddddd',
                'WORK',
                'work',
                '#445566',
                '2026-07-28T12:00:00Z',
                '2026-07-28T12:00:00Z'
             )",
            [],
        );
        assert!(duplicate_normalized.is_err());
    }

    #[test]
    fn documented_cascades_and_set_null_hold() {
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();

        connection
            .execute_batch(
                "
INSERT INTO projects(id, name, color, created_at, updated_at) VALUES
    ('p1', 'Parent', '#111111', '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z'),
    ('p2', 'Child', '#222222', '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z');
UPDATE projects SET parent_id = 'p1' WHERE id = 'p2';

INSERT INTO sections(id, project_id, name, created_at, updated_at) VALUES
    ('s1', 'p1', 'Section', '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z');

INSERT INTO tags(id, name, name_normalized, color, created_at, updated_at) VALUES
    ('g1', 'Tag', 'tag', '#333333', '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z');

INSERT INTO tasks(
    id, title, status, project_id, section_id, parent_id, created_at, updated_at, revision
) VALUES
    ('t1', 'Parent task', 'pending', 'p1', 's1', NULL,
     '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z', 1),
    ('t2', 'Child task', 'pending', 'p1', 's1', 't1',
     '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z', 1);

INSERT INTO task_tags(task_id, tag_id) VALUES ('t1', 'g1');
INSERT INTO comments(id, task_id, content, created_at, updated_at) VALUES
    ('c1', 't1', 'hello', '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z');
INSERT INTO task_relations(from_task_id, to_task_id, kind) VALUES ('t1', 't2', 'blocks');
INSERT INTO task_activity(
    revision, sequence, operation_id, task_id, action, created_at
) VALUES
    (1, 0, 'op-t1', 't1', 'created', '2026-07-28T12:00:00Z');
",
            )
            .unwrap();

        // Child project self-parent RESTRICT blocks deleting a still-referenced parent.
        let blocked = connection.execute("DELETE FROM projects WHERE id = 'p1'", []);
        assert!(blocked.is_err());

        // Reparent then delete project: sections cascade; task project/section null out.
        connection
            .execute("UPDATE projects SET parent_id = NULL WHERE id = 'p2'", [])
            .unwrap();
        connection
            .execute("DELETE FROM projects WHERE id = 'p1'", [])
            .unwrap();

        let section_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM sections WHERE id = 's1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(section_count, 0);

        let (project_id, section_id): (Option<String>, Option<String>) = connection
            .query_row(
                "SELECT project_id, section_id FROM tasks WHERE id = 't1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(project_id, None);
        assert_eq!(section_id, None);

        // Deleting a parent task nulls child parent_id and cascades owned rows.
        connection
            .execute("DELETE FROM tasks WHERE id = 't1'", [])
            .unwrap();
        let child_parent: Option<String> = connection
            .query_row("SELECT parent_id FROM tasks WHERE id = 't2'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(child_parent, None);

        let tag_links: i64 = connection
            .query_row("SELECT COUNT(*) FROM task_tags", [], |row| row.get(0))
            .unwrap();
        let comments: i64 = connection
            .query_row("SELECT COUNT(*) FROM comments", [], |row| row.get(0))
            .unwrap();
        let relations: i64 = connection
            .query_row("SELECT COUNT(*) FROM task_relations", [], |row| row.get(0))
            .unwrap();
        assert_eq!((tag_links, comments, relations), (0, 0, 0));

        // task_activity retains the deleted task_id.
        let activity_task: String = connection
            .query_row(
                "SELECT task_id FROM task_activity WHERE revision = 1 AND sequence = 0",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(activity_task, "t1");

        // Tag uniqueness already covered; project child remains.
        let child_project: i64 = connection
            .query_row("SELECT COUNT(*) FROM projects WHERE id = 'p2'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(child_project, 1);

        // Section delete nulls task section while leaving project membership.
        connection
            .execute(
                "INSERT INTO projects(id, name, color, created_at, updated_at) VALUES
                 ('p3', 'Keep', '#444444', '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO sections(id, project_id, name, created_at, updated_at) VALUES
                 ('s2', 'p3', 'Temp', '2026-07-28T12:00:00Z', '2026-07-28T12:00:00Z')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE tasks SET project_id = 'p3', section_id = 's2' WHERE id = 't2'",
                [],
            )
            .unwrap();
        connection
            .execute("DELETE FROM sections WHERE id = 's2'", [])
            .unwrap();
        let (project_id, section_id): (Option<String>, Option<String>) = connection
            .query_row(
                "SELECT project_id, section_id FROM tasks WHERE id = 't2'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(project_id.as_deref(), Some("p3"));
        assert_eq!(section_id, None);
    }

    #[test]
    fn receipt_retention_and_operation_undo_constraints() {
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();

        connection
            .execute(
                "INSERT INTO operation_receipts(operation_id, request_json, response_json)
                 VALUES ('op-source', '{\"a\":1}', '{\"b\":2}')",
                [],
            )
            .unwrap();

        // Migrated-style NULL pair is allowed; half-filled retention timestamps are not.
        let half_created = connection.execute(
            "UPDATE operation_receipts SET created_at = '2026-07-28T12:00:00Z'
             WHERE operation_id = 'op-source'",
            [],
        );
        assert!(half_created.is_err());

        connection
            .execute(
                "UPDATE operation_receipts
                 SET created_at = '2026-07-28T12:00:00Z',
                     expires_at = '2026-08-27T12:00:00Z'
                 WHERE operation_id = 'op-source'",
                [],
            )
            .unwrap();

        // Undo rows require an existing source receipt.
        let orphan_undo = connection.execute(
            "INSERT INTO operation_undo(
                source_operation_id, source_revision, inverse_json, post_image_json
             ) VALUES ('missing', 1, '{\"inverse\":true}', '{\"post\":true}')",
            [],
        );
        assert!(orphan_undo.is_err());

        connection
            .execute(
                "INSERT INTO operation_undo(
                    source_operation_id, source_revision, inverse_json, post_image_json
                 ) VALUES ('op-source', 1, '{\"inverse\":true}', '{\"post\":true}')",
                [],
            )
            .unwrap();

        let bad_revision = connection.execute(
            "UPDATE operation_undo SET source_revision = 0
             WHERE source_operation_id = 'op-source'",
            [],
        );
        assert!(bad_revision.is_err());

        let half_undone = connection.execute(
            "UPDATE operation_undo SET undone_by_operation_id = 'op-undo'
             WHERE source_operation_id = 'op-source'",
            [],
        );
        assert!(half_undone.is_err());

        connection
            .execute(
                "INSERT INTO operation_receipts(
                    operation_id, request_json, response_json, created_at, expires_at
                 ) VALUES (
                    'op-undo',
                    '{\"undo\":true}',
                    '{\"ok\":true}',
                    '2026-07-28T12:05:00Z',
                    '2026-08-27T12:05:00Z'
                 )",
                [],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE operation_undo
                 SET undone_by_operation_id = 'op-undo',
                     undone_at = '2026-07-28T12:05:00Z'
                 WHERE source_operation_id = 'op-source'",
                [],
            )
            .unwrap();

        // Unique undone_by_operation_id prevents two sources claiming one undo receipt.
        connection
            .execute(
                "INSERT INTO operation_receipts(operation_id, request_json, response_json)
                 VALUES ('op-other', '{}', '{}')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO operation_undo(
                    source_operation_id, source_revision, inverse_json, post_image_json
                 ) VALUES ('op-other', 2, '{}', '{}')",
                [],
            )
            .unwrap();
        let duplicate_undone_by = connection.execute(
            "UPDATE operation_undo
             SET undone_by_operation_id = 'op-undo',
                 undone_at = '2026-07-28T12:06:00Z'
             WHERE source_operation_id = 'op-other'",
            [],
        );
        assert!(duplicate_undone_by.is_err());

        // Deleting a receipt cascades its undo row; request/response of others stay put.
        connection
            .execute(
                "DELETE FROM operation_receipts WHERE operation_id = 'op-source'",
                [],
            )
            .unwrap();
        let undo_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM operation_undo", [], |row| row.get(0))
            .unwrap();
        assert_eq!(undo_count, 1);
        let remaining: String = connection
            .query_row(
                "SELECT source_operation_id FROM operation_undo",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining, "op-other");
    }

    #[test]
    fn v6_in_place_authorities_are_repaired_after_original_snapshot() {
        for (name, drop_sql) in [
            (
                "idx_ai_run_state_state",
                "DROP INDEX idx_ai_run_state_state;",
            ),
            (
                "idx_ai_messages_daily_briefing_active",
                "DROP INDEX idx_ai_messages_daily_briefing_active;",
            ),
            (
                "idx_ai_messages_briefing_date",
                "DROP INDEX idx_ai_messages_briefing_date;",
            ),
            (
                "ai_response_invalidations",
                "DROP TABLE ai_response_invalidations;",
            ),
        ] {
            let db = TestDb::new();
            let mut connection = db.open();
            db.migrate(&mut connection).unwrap();
            drop_v7_schema(&connection);
            connection.execute_batch(drop_sql).unwrap();
            assert_eq!(current_version(&connection).unwrap(), 6, "{name}");
            assert!(!schema_object_exists(&connection, name), "{name}");

            db.migrate(&mut connection).unwrap();
            assert_eq!(current_version(&connection).unwrap(), 7, "{name}");
            assert_v7_authority(&connection).unwrap();
            let backup_dir = db.profile_dir().join(PRE_MIGRATION_BACKUP_DIR);
            let backups = list_pre_migration_backups(&backup_dir, PRE_V7_BACKUP_PREFIX).unwrap();
            assert_eq!(backups.len(), 1, "{name}");
            verify_pre_migration_backup(&backups[0], 6).unwrap();
            let snapshot = open_readonly(&backups[0]).unwrap();
            assert!(!schema_object_exists(&snapshot, name), "{name}");
            assert!(schema_object_exists(&connection, name), "{name}");
        }
    }

    #[test]
    fn v6_reminder_comparison_timestamps_are_normalized_without_changing_snapshot() {
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();
        drop_v7_schema(&connection);
        connection
            .execute_batch(
                "INSERT INTO tasks(
                    id, title, status, remind_at, created_at, updated_at, revision
                 ) VALUES (
                    'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa', 'Reminder', 'pending',
                    '2026-08-04T12:00:00.1Z', '2026-08-04T11:00:00Z',
                    '2026-08-04T11:00:00Z', 1
                 );
                 INSERT INTO reminder_occurrences(
                    task_id, remind_at, state, claim_term, claim_expires_at, attempts,
                    next_attempt_at, created_at, updated_at
                 ) VALUES (
                    'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
                    '2026-08-04T12:00:00.2Z', 'claimed', 'term',
                    '2026-08-04T12:00:00.3Z', 1, '2026-08-04T12:00:00.4Z',
                    '2026-08-04T12:00:00.5Z', '2026-08-04T12:00:00.6Z'
                 );
                 INSERT INTO reminder_delivery_lease(
                    singleton, fence_term, expires_at, updated_at
                 ) VALUES (
                    1, 'term', '2026-08-04T12:00:00.7Z',
                    '2026-08-04T12:00:00.8Z'
                 );",
            )
            .unwrap();
        let original = reminder_authority_timestamps(&connection);

        db.migrate(&mut connection).unwrap();
        let expected = vec![
            "2026-08-04T12:00:00.100000000Z",
            "2026-08-04T12:00:00.200000000Z",
            "2026-08-04T12:00:00.300000000Z",
            "2026-08-04T12:00:00.400000000Z",
            "2026-08-04T12:00:00.500000000Z",
            "2026-08-04T12:00:00.600000000Z",
            "2026-08-04T12:00:00.700000000Z",
            "2026-08-04T12:00:00.800000000Z",
        ];
        assert_eq!(reminder_authority_timestamps(&connection), expected);

        let backup_dir = db.profile_dir().join(PRE_MIGRATION_BACKUP_DIR);
        let backups = list_pre_migration_backups(&backup_dir, PRE_V7_BACKUP_PREFIX).unwrap();
        assert_eq!(backups.len(), 1);
        verify_pre_migration_backup(&backups[0], 6).unwrap();
        let snapshot = open_readonly(&backups[0]).unwrap();
        assert_eq!(reminder_authority_timestamps(&snapshot), original);
    }

    #[test]
    fn current_v7_normal_open_rejects_plugin_foreign_key_orphans_without_repair() {
        for table in ["plugin_kv", "plugin_event_cursors"] {
            let db = TestDb::new();
            let mut connection = db.open();
            db.migrate(&mut connection).unwrap();
            let event_epoch: String = connection
                .query_row(
                    "SELECT event_epoch FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            drop(connection);

            let hostile = Connection::open(&db.path).unwrap();
            hostile.pragma_update(None, "foreign_keys", false).unwrap();
            if table == "plugin_kv" {
                hostile
                    .execute(
                        "INSERT INTO plugin_kv(plugin_id, key, value, updated_at)
                         VALUES ('orphan-plugin', 'key', X'01', '2026-08-04T12:00:00Z')",
                        [],
                    )
                    .unwrap();
            } else {
                hostile
                    .execute(
                        "INSERT INTO plugin_event_cursors(
                            plugin_id, event_epoch, revision, resync_required, updated_at
                         ) VALUES (
                            'orphan-plugin', ?1, 0, 0, '2026-08-04T12:00:00Z'
                         )",
                        [event_epoch],
                    )
                    .unwrap();
            }
            drop(hostile);

            assert!(
                crate::ProfileOwner::open(db.profile_dir()).is_err(),
                "{table}"
            );
            let retained = Connection::open(&db.path).unwrap();
            let count: i64 = retained
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 1, "{table}");
        }
    }

    #[test]
    fn v6_to_v7_is_atomic_and_retains_verified_snapshot() {
        let _serial = V7_FAILURE_TEST_LOCK.lock().unwrap();
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();
        drop_v7_schema(&connection);
        assert_eq!(current_version(&connection).unwrap(), 6);

        db.migrate(&mut connection).unwrap();
        assert_eq!(current_version(&connection).unwrap(), 7);
        assert_v7_authority(&connection).unwrap();
        let backup_dir = db.profile_dir().join(PRE_MIGRATION_BACKUP_DIR);
        let backups = list_pre_migration_backups(&backup_dir, PRE_V7_BACKUP_PREFIX).unwrap();
        assert_eq!(backups.len(), 1);
        verify_pre_migration_backup(&backups[0], 6).unwrap();
    }

    #[test]
    fn v7_precommit_failure_rolls_back_and_exact_retry_succeeds() {
        let _serial = V7_FAILURE_TEST_LOCK.lock().unwrap();
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();
        drop_v7_schema(&connection);

        FAIL_BEFORE_V7_COMMIT.with(|fail| fail.set(true));
        let error = db.migrate(&mut connection).unwrap_err();
        assert!(error.to_string().contains("pre-commit"));
        assert_eq!(current_version(&connection).unwrap(), 6);
        assert!(!table_names(&connection).contains("plugins"));
        let backup_dir = db.profile_dir().join(PRE_MIGRATION_BACKUP_DIR);
        let backups = list_pre_migration_backups(&backup_dir, PRE_V7_BACKUP_PREFIX).unwrap();
        assert_eq!(backups.len(), 1);
        verify_pre_migration_backup(&backups[0], 6).unwrap();

        db.migrate(&mut connection).unwrap();
        assert_eq!(current_version(&connection).unwrap(), 7);
        assert_v7_authority(&connection).unwrap();
    }

    #[test]
    fn committed_v7_never_reports_post_commit_diagnostic_failure() {
        let _serial = V7_FAILURE_TEST_LOCK.lock().unwrap();
        let db = TestDb::new();
        let mut connection = db.open();
        db.migrate(&mut connection).unwrap();
        drop_v7_schema(&connection);

        FAIL_AFTER_V7_COMMIT.with(|fail| fail.set(true));
        db.migrate(&mut connection).unwrap();
        assert_eq!(current_version(&connection).unwrap(), 7);
        assert_v7_authority(&connection).unwrap();
    }

    const SCHEMA_V1_ORIGINAL: &str = include_str!("../tests/fixtures/schema-v1-original.sql");

    fn only_snapshot(db: &TestDb, prefix: &str) -> PathBuf {
        let paths =
            list_pre_migration_backups(&db.profile_dir().join(PRE_MIGRATION_BACKUP_DIR), prefix)
                .unwrap();
        let [path]: [PathBuf; 1] = paths.try_into().expect("one verified snapshot");
        path
    }

    fn fixture_operation(revision: u64) -> OperationId {
        OperationId::parse(&format!("22222222-2222-7222-8222-22222222222{revision}")).unwrap()
    }

    fn fixture_task() -> TaskId {
        TaskId::parse("11111111-1111-7111-8111-111111111111").unwrap()
    }

    fn original_receipts(connection: &Connection) -> Vec<(String, String, String)> {
        let mut statement = connection
            .prepare(
                "SELECT operation_id, request_json, response_json FROM operation_receipts
                 ORDER BY operation_id",
            )
            .unwrap();
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    async fn replay_original_receipts(repo: &SqliteRepository) -> Vec<CommittedMutation> {
        let task = fixture_task();
        let deleted_task = TaskId::parse("11111111-1111-7111-8111-111111111112").unwrap();
        let now = "2026-08-01T00:00:00Z".parse().unwrap();
        let date = "2026-07-28".parse().unwrap();
        let mut draft = TaskDraft::new(TaskTitle::new("Original title").unwrap());
        draft.due_date = Some(date);
        let temporal = TemporalContext::new(date, TimeZone::UTC);
        let patch = TaskPatch {
            title: Some(TaskTitle::new("Renamed task").unwrap()),
            due_date: Some(None),
            ..TaskPatch::default()
        };
        let replay = vec![
            repo.create_task(fixture_operation(1), TaskId::new(), draft, now)
                .await
                .unwrap(),
            repo.patch_task(fixture_operation(2), task, patch, now)
                .await
                .unwrap(),
            repo.complete_task(fixture_operation(3), task, now, temporal.clone())
                .await
                .unwrap(),
            repo.uncomplete_task(fixture_operation(4), task, now, temporal)
                .await
                .unwrap(),
            repo.create_task(
                fixture_operation(5),
                TaskId::new(),
                TaskDraft::new(TaskTitle::new("Deleted later").unwrap()),
                now,
            )
            .await
            .unwrap(),
            repo.delete_task(fixture_operation(6), deleted_task, now)
                .await
                .unwrap(),
        ];
        for (index, response) in replay.iter().enumerate() {
            assert!(!response.newly_committed);
            assert_eq!(response.event.revision, index as u64 + 1);
        }
        assert_eq!(replay[0].task().unwrap().id, task);
        assert_eq!(replay[0].task().unwrap().due_date, Some(date));
        assert_eq!(replay[1].event.event_type.as_str(), EventType::TASK_UPDATED);
        assert_eq!(replay[1].task().unwrap().due_date, None);
        assert_eq!(replay[2].task().unwrap().status, TaskStatus::Completed);
        assert_eq!(
            replay[3].uncomplete_outcome,
            Some(UncompleteOutcome::SourceOnly)
        );
        assert_eq!(replay[4].task().unwrap().id, deleted_task);
        assert!(replay[5].task().is_none());
        assert!(replay[5].event.resync.tasks);
        assert_eq!(repo.get_sync_state().await.unwrap().revision, 6);
        replay
    }

    #[tokio::test]
    async fn schema_v1_worker_reopens_replays_backs_up_and_restores() {
        let db = TestDb::new();
        let connection = Connection::open(&db.path).unwrap();
        connection.execute_batch(SCHEMA_V1_ORIGINAL).unwrap();
        let original_schema = read_user_schema(&connection).unwrap();
        let receipts = original_receipts(&connection);
        drop(connection);

        drop(ProfileOwner::open(db.profile_dir()).unwrap());
        let snapshot = only_snapshot(&db, "pre-v1-");
        verify_pre_migration_backup(&snapshot, 1).unwrap();
        let original = open_readonly(&snapshot).unwrap();
        assert_eq!(read_user_schema(&original).unwrap(), original_schema);
        assert_eq!(original_receipts(&original), receipts);
        drop(original);

        let owner = ProfileOwner::open(db.profile_dir()).unwrap();
        let repo = owner.repository();
        assert_eq!(
            repo.get_task(fixture_task()).await.unwrap().title.as_str(),
            "Renamed task"
        );
        let exact = replay_original_receipts(&repo).await;
        let EventCatchUp::Page { events, .. } = repo.list_events(0).await.unwrap() else {
            panic!("original event history must remain readable");
        };
        assert!(
            events
                .iter()
                .eq(exact.iter().map(|response| &response.event))
        );
        let now = Timestamp::now();
        assert_eq!(
            repo.create_task(
                fixture_operation(1),
                TaskId::new(),
                TaskDraft::new(TaskTitle::new("different").unwrap()),
                now,
            )
            .await
            .unwrap_err(),
            RepositoryError::IdempotencyMismatch
        );
        let before_restore = repo.get_sync_state().await.unwrap();
        let backup = repo.create_backup().await.unwrap();
        let after_backup_task = TaskId::new();
        repo.create_task(
            fixture_operation(7),
            after_backup_task,
            TaskDraft::new(TaskTitle::new("created after backup").unwrap()),
            now,
        )
        .await
        .unwrap();
        let candidate = repo.prepare_restore(backup).await.unwrap();
        repo.restore_backup(candidate).await.unwrap();
        assert_eq!(
            repo.get_task(after_backup_task).await.unwrap_err(),
            RepositoryError::NotFound
        );
        assert_ne!(
            repo.get_sync_state().await.unwrap().event_epoch,
            before_restore.event_epoch
        );
        drop(repo);
        drop(owner);

        let reopened = ProfileOwner::open(db.profile_dir()).unwrap();
        assert_eq!(
            replay_original_receipts(&reopened.repository()).await,
            exact
        );
    }

    #[tokio::test]
    async fn schema_v1_worker_resumes_partial_upgrade_and_repairs_current_historical_receipts() {
        for (version, prefix) in [(6, PRE_V7_BACKUP_PREFIX), (7, "pre-receipts-v7-")] {
            let db = TestDb::new();
            let mut connection = db.open();
            connection
                .pragma_update(None, "wal_autocheckpoint", 0)
                .unwrap();
            connection.execute_batch(SCHEMA_V1_ORIGINAL).unwrap();
            if version == 7 {
                // Later v1 DDL enabled the prior upgrader to finish, but backup
                // still couldn't read the unchanged schema v1 receipts.
                connection.execute_batch("DROP TABLE app_state;").unwrap();
                connection.execute_batch(APP_STATE_SCHEMA).unwrap();
                connection
                    .execute_batch("INSERT INTO app_state VALUES (1, 6);")
                    .unwrap();
            }
            for next in 2..=version {
                let tx = connection.transaction().unwrap();
                match next {
                    2 => apply_v2(&tx).unwrap(),
                    3 => apply_v3(&tx).unwrap(),
                    4 => apply_v4(&tx).unwrap(),
                    5 => apply_v5(&tx, false, false).unwrap(),
                    6 => apply_v6(&tx).unwrap(),
                    7 => apply_v7(&tx).unwrap(),
                    _ => unreachable!(),
                }
                record_version(&tx, next).unwrap();
                tx.commit().unwrap();
            }
            if version == 7 {
                // The receipt can outlive its compacted event; activity remains.
                connection
                    .execute_batch("DELETE FROM events WHERE revision = 1;")
                    .unwrap();
            }
            let epoch: String = connection
                .query_row(
                    "SELECT event_epoch FROM app_state WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            let receipts = original_receipts(&connection);
            let schema = read_user_schema(&connection).unwrap();
            // Keep the writer open so WAL-only history must be in the snapshot.
            assert!(
                fs::metadata(db.path.with_extension("sqlite3-wal"))
                    .unwrap()
                    .len()
                    > 32
            );
            let owner = ProfileOwner::open(db.profile_dir()).unwrap();
            drop(connection);
            let path = only_snapshot(&db, prefix);
            let original = open_readonly(&path).unwrap();
            assert_eq!(current_version(&original).unwrap(), version);
            assert_eq!(read_user_schema(&original).unwrap(), schema);
            assert_eq!(original_receipts(&original), receipts);
            let repo = owner.repository();
            assert_eq!(repo.get_sync_state().await.unwrap().event_epoch, epoch);
            replay_original_receipts(&repo).await;
            repo.create_backup().await.unwrap();
        }
    }

    const CAPTURE_INPUT: &str = "Buy milk #errands";

    async fn capture_with_new_tag(repo: &SqliteRepository) -> (OperationId, TagId) {
        let capture = OperationId::new();
        let clock = Timestamp::now().to_zoned_datetime(TimeZone::UTC);
        let created = repo
            .capture_task(
                capture,
                CAPTURE_INPUT.into(),
                junban_app::CaptureDefaults::default(),
                clock,
            )
            .await
            .unwrap();
        (capture, created.task().unwrap().tag_ids[0])
    }

    /// The request Quick Capture stored for a new tag before it wrote a request object.
    fn legacy_tag_request(capture: OperationId, tag: TagId) -> String {
        serde_json::to_string(&("capture_tag", capture, tag)).unwrap()
    }

    fn tag_receipt(connection: &Connection, tag: TagId) -> (String, String) {
        connection
            .query_row(
                "SELECT operation_id, request_json FROM operation_receipts
                 WHERE json_extract(response_json, '$.event.primary.id') = ?1",
                [tag.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
    }

    fn set_receipt_request(connection: &Connection, operation_id: &str, request: &str) {
        connection
            .execute(
                "UPDATE operation_receipts SET request_json = ?1 WHERE operation_id = ?2",
                [request, operation_id],
            )
            .unwrap();
    }

    #[tokio::test]
    async fn legacy_capture_tag_receipt_is_repaired_once_and_round_trips_a_backup() {
        let db = TestDb::new();
        let owner = ProfileOwner::open(db.profile_dir()).unwrap();
        let (capture, tag) = capture_with_new_tag(&owner.repository()).await;
        drop(owner);
        let connection = db.open();
        let (tag_operation, written) = tag_receipt(&connection, tag);
        assert_eq!(
            written,
            serde_json::to_string(&Req::CaptureTag {
                capture_operation_id: capture,
                tag_id: tag,
            })
            .unwrap()
        );
        set_receipt_request(
            &connection,
            &tag_operation,
            &legacy_tag_request(capture, tag),
        );
        let legacy = original_receipts(&connection);
        drop(connection);

        let owner = ProfileOwner::open(db.profile_dir()).unwrap();
        let original = open_readonly(&only_snapshot(&db, "pre-receipts-v7-")).unwrap();
        assert_eq!(original_receipts(&original), legacy);
        assert_eq!(tag_receipt(&db.open(), tag).1, written);
        let repaired = original_receipts(&db.open());
        drop(owner);

        // Nothing is left to repair, so a second open neither snapshots nor rewrites.
        let owner = ProfileOwner::open(db.profile_dir()).unwrap();
        only_snapshot(&db, "pre-receipts-v7-");
        assert_eq!(original_receipts(&db.open()), repaired);

        let repo = owner.repository();
        let backup = repo.create_backup().await.unwrap();
        let later = TaskId::new();
        repo.create_task(
            OperationId::new(),
            later,
            TaskDraft::new(TaskTitle::new("created after backup").unwrap()),
            Timestamp::now(),
        )
        .await
        .unwrap();
        let candidate = repo.prepare_restore(backup).await.unwrap();
        repo.restore_backup(candidate).await.unwrap();
        assert_eq!(
            repo.get_task(later).await.unwrap_err(),
            RepositoryError::NotFound
        );
        assert_eq!(original_receipts(&db.open()), repaired);
        let clock = Timestamp::now().to_zoned_datetime(TimeZone::UTC);
        let replay = repo
            .capture_task(
                capture,
                CAPTURE_INPUT.into(),
                junban_app::CaptureDefaults::default(),
                clock,
            )
            .await
            .unwrap();
        assert_eq!(replay.task().unwrap().tag_ids, vec![tag]);
        assert_eq!(repo.list_catalog().await.unwrap().tags.len(), 1);
    }

    #[tokio::test]
    async fn unrelated_tuple_receipts_stay_untouched_and_still_fail_backup() {
        let db = TestDb::new();
        let owner = ProfileOwner::open(db.profile_dir()).unwrap();
        let repo = owner.repository();
        let (capture, tag) = capture_with_new_tag(&repo).await;
        let task = repo
            .create_task(
                OperationId::new(),
                TaskId::new(),
                TaskDraft::new(TaskTitle::new("not a tag").unwrap()),
                Timestamp::now(),
            )
            .await
            .unwrap();
        drop(repo);
        drop(owner);
        let connection = db.open();
        // Bytes the old writer never produced, and the exact tuple on a receipt that
        // created a task rather than the named tag.
        let (tag_operation, _) = tag_receipt(&connection, tag);
        let uppercase = format!(
            r#"["capture_tag","{capture}","{}"]"#,
            tag.to_string().to_uppercase()
        );
        set_receipt_request(&connection, &tag_operation, &uppercase);
        set_receipt_request(
            &connection,
            &task.event.operation_id.to_string(),
            &legacy_tag_request(capture, tag),
        );
        let receipts = original_receipts(&connection);
        drop(connection);

        let owner = ProfileOwner::open(db.profile_dir()).unwrap();
        assert!(!db.profile_dir().join(PRE_MIGRATION_BACKUP_DIR).exists());
        assert_eq!(original_receipts(&db.open()), receipts);
        assert_eq!(
            owner.repository().create_backup().await.unwrap_err(),
            RepositoryError::Storage("receipt request is not a contract object".to_owned())
        );
    }

    #[tokio::test]
    async fn schema_v1_worker_mid_upgrade_failure_leaves_recoverable_original() {
        let db = TestDb::new();
        let connection = Connection::open(&db.path).unwrap();
        connection.execute_batch(SCHEMA_V1_ORIGINAL).unwrap();
        let receipts = original_receipts(&connection);
        let schema = read_user_schema(&connection).unwrap();
        drop(connection);
        *FAIL_HISTORICAL_MIGRATION_PROFILE.lock().unwrap() = Some(db.profile_dir().to_owned());
        let failure = ProfileOwner::open(db.profile_dir())
            .err()
            .unwrap()
            .to_string();
        assert!(failure.contains("pre-commit"), "{failure}");
        let path = only_snapshot(&db, "pre-v1-");
        let filename = path.file_name().unwrap().to_str().unwrap();
        assert!(failure.contains(filename), "{failure}");

        for original in [&db.path, &path] {
            let connection = open_readonly(original).unwrap();
            assert_eq!(read_user_schema(&connection).unwrap(), schema);
            assert_eq!(current_version(&connection).unwrap(), 1);
            assert_eq!(original_receipts(&connection), receipts);
        }
        let recovered = TestDb::new();
        fs::copy(path, &recovered.path).unwrap();
        let owner = ProfileOwner::open(recovered.profile_dir()).unwrap();
        replay_original_receipts(&owner.repository()).await;
        owner.repository().create_backup().await.unwrap();
    }

    #[test]
    fn schema_v1_worker_requires_snapshot_before_any_profile_database_write() {
        let db = TestDb::new();
        let connection = Connection::open(&db.path).unwrap();
        connection.execute_batch(SCHEMA_V1_ORIGINAL).unwrap();
        drop(connection);
        let original_bytes = fs::read(&db.path).unwrap();
        fs::write(db.profile_dir().join("backups"), b"not a directory").unwrap();

        let failure = ProfileOwner::open(db.profile_dir())
            .err()
            .unwrap()
            .to_string();
        assert!(
            failure.contains("pre-migration backup I/O error"),
            "{failure}"
        );
        assert_eq!(fs::read(&db.path).unwrap(), original_bytes);
    }

    #[test]
    fn failed_schema_v1_upgrades_keep_bounded_verified_snapshots() {
        let db = TestDb::new();
        let connection = Connection::open(&db.path).unwrap();
        connection.execute_batch(SCHEMA_V1_ORIGINAL).unwrap();
        connection
            .execute(
                "UPDATE operation_receipts SET request_json = ?1 WHERE operation_id = ?2",
                params![
                    r#"{"action":"create","title":"not what was committed","due_date":"2026-07-28"}"#,
                    fixture_operation(1).to_string(),
                ],
            )
            .unwrap();
        let original = original_receipts(&connection);
        drop(connection);

        let original_bytes = fs::read(&db.path).unwrap();
        let mut first_snapshot = None;
        let backup_dir = db.profile_dir().join(PRE_MIGRATION_BACKUP_DIR);
        for _ in 0..PRE_MIGRATION_BACKUP_RETAIN + 2 {
            let failure = ProfileOwner::open(db.profile_dir())
                .err()
                .unwrap()
                .to_string();
            assert!(
                failure.contains("schema v1 request disagrees with its response"),
                "{failure}"
            );
            let snapshots = list_pre_migration_backups(&backup_dir, "pre-v1-").unwrap();
            assert!(snapshots.len() <= PRE_MIGRATION_BACKUP_RETAIN);
            assert!(
                snapshots
                    .iter()
                    .any(|path| failure.contains(path.file_name().unwrap().to_str().unwrap())),
                "{failure}"
            );
            let first = first_snapshot.get_or_insert_with(|| snapshots[0].clone());
            assert!(snapshots.contains(first));
            for snapshot in snapshots {
                verify_pre_migration_backup(&snapshot, 1).unwrap();
                assert_eq!(
                    original_receipts(&open_readonly(&snapshot).unwrap()),
                    original
                );
            }
        }
        assert_eq!(fs::read(&db.path).unwrap(), original_bytes);
        let connection = open_readonly(&db.path).unwrap();
        assert_eq!(current_version(&connection).unwrap(), 1);
        assert_eq!(original_receipts(&connection), original);
    }

    fn table_columns(connection: &Connection, table: &str) -> Vec<String> {
        let mut statement = connection
            .prepare(&format!("PRAGMA table_info({table})"))
            .unwrap();
        statement
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .map(|row| row.unwrap())
            .collect()
    }
}

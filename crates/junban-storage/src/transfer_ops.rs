//! Import preview and atomic apply for transfer formats.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs::{self, OpenOptions},
    io::{BufWriter, Write},
    path::Path,
};

use jiff::Timestamp;
use junban_app::{
    AffectedIds, CommittedEvent, CommittedMutation, EventType, ExportFormat, RepositoryError,
    ResyncScope, StagedFile,
};
use junban_domain::{
    CSV_TRANSFER_HEADER, EntityName, HexColor, MARKDOWN_TRANSFER_HEADER, MAX_BULK_IDS, OperationId,
    Project, ProjectId, Tag, TagId, TagName, Task, TaskActivityAction, TaskDraft, TaskId,
    TransferApply, TransferFormat, TransferPreview, draft_to_task_fields, preview_transfer,
    write_csv_transfer_task, write_markdown_transfer_task,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::helpers::{validate_task_refs, validation};
use crate::ops_types::{Inverse, post_from_tasks, undo_pair};
use crate::rows::{
    TASK_COLUMNS, field_activity, insert_new_task, load_project, load_tag, normalize_tag_name,
    revision_to_i64, storage_error, task_from_row,
};
use crate::tx::{MutationEffect, canonical_json, mutate};
use crate::{ensure_private_dir, set_private_file_permissions};

/// Default color for projects/tags created during import when none is provided.
const IMPORT_DEFAULT_COLOR: &str = "#6b7280";

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Req<'a> {
    ApplyImport {
        format: TransferFormat,
        fingerprint: &'a str,
        project_name_mapping: &'a [(String, String)],
        tag_name_mapping: &'a [(String, String)],
    },
}

pub(crate) fn preview_import(
    _connection: &Connection,
    format: TransferFormat,
    content: &str,
) -> Result<TransferPreview, RepositoryError> {
    preview_transfer(format, content).map_err(map_transfer)
}

pub(crate) fn apply_import(
    connection: &mut Connection,
    operation_id: OperationId,
    apply: TransferApply,
    now: Timestamp,
) -> Result<CommittedMutation, RepositoryError> {
    let request = canonical_json(&Req::ApplyImport {
        format: apply.format,
        fingerprint: &apply.fingerprint,
        project_name_mapping: &apply.project_name_mapping,
        tag_name_mapping: &apply.tag_name_mapping,
    })?;
    // Content is intentionally excluded from the canonical receipt request so exact
    // retries with the same operation id and fingerprint replay without re-hashing
    // multi-megabyte payloads into the receipt key. The fingerprint binds content.
    mutate(
        connection,
        operation_id,
        request,
        now,
        move |tx, revision| {
            let preview = preview_transfer(apply.format, &apply.content).map_err(map_transfer)?;
            if preview.content_fingerprint != apply.fingerprint {
                return Err(RepositoryError::Conflict);
            }
            let project_map = mapping_table(&apply.project_name_mapping);
            let tag_map = mapping_table(&apply.tag_name_mapping);

            let mut project_ids_by_name = HashMap::with_capacity(preview.project_names.len());
            let mut created_projects = Vec::new();
            for original in &preview.project_names {
                let resolved = project_map
                    .get(original.as_str())
                    .copied()
                    .unwrap_or(original.as_str());
                let (id, created) = ensure_project_named(tx, resolved, now)?;
                project_ids_by_name.insert(original.as_str(), id);
                if created {
                    created_projects.push(load_project(tx, id)?);
                }
            }

            let mut tag_ids_by_name = HashMap::with_capacity(preview.tag_names.len());
            let mut created_tags = Vec::new();
            for original in &preview.tag_names {
                let resolved = tag_map
                    .get(original.as_str())
                    .copied()
                    .unwrap_or(original.as_str());
                let (id, created) = ensure_tag_named(tx, resolved, now)?;
                tag_ids_by_name.insert(original.as_str(), id);
                if created {
                    created_tags.push(load_tag(tx, id)?);
                }
            }

            let mut created_tasks = Vec::with_capacity(preview.drafts.len());
            let mut activity = Vec::with_capacity(preview.drafts.len());
            for (index, draft) in preview.drafts.iter().enumerate() {
                let (title, description, priority, due_date) =
                    draft_to_task_fields(draft).map_err(map_transfer)?;
                let project_id = draft
                    .project_name
                    .as_deref()
                    .and_then(|name| project_ids_by_name.get(name.trim()).copied());
                let mut seen_tags = HashSet::new();
                let tag_ids = draft
                    .tag_names
                    .iter()
                    .filter_map(|name| tag_ids_by_name.get(name.trim()).copied())
                    .filter(|id| seen_tags.insert(*id))
                    .collect();

                let mut task_draft = TaskDraft::new(title);
                task_draft.description = description;
                task_draft.priority = priority;
                task_draft.due_date = due_date;
                task_draft.project_id = project_id;
                task_draft.tag_ids = tag_ids;

                let task_id = TaskId::new();
                let mut task =
                    Task::from_draft(task_id, task_draft, now, revision).map_err(validation)?;
                validate_task_refs(tx, &task)?;
                insert_new_task(tx, &mut task)?;
                activity.push(field_activity(
                    revision,
                    u32::try_from(index).unwrap_or(0),
                    operation_id,
                    task.id,
                    TaskActivityAction::Created,
                    Some("import"),
                    None,
                    Some(apply.format.as_str().to_owned()),
                    now,
                ));
                created_tasks.push(task);
            }

            let task_ids: Vec<TaskId> = created_tasks.iter().map(|task| task.id).collect();
            let mut post = post_from_tasks(created_tasks);
            for project in &created_projects {
                post.projects
                    .insert(project.id.to_string(), project.clone());
            }
            for tag in &created_tags {
                post.tags.insert(tag.id.to_string(), tag.clone());
            }
            let created_project_ids = created_projects.iter().map(|item| item.id).collect();
            let created_tag_ids = import_event_tag_ids(created_tags.iter().map(|item| item.id));
            let undo = undo_pair(
                &Inverse::DeleteImport {
                    task_ids: task_ids.clone(),
                    projects: created_projects,
                    tags: created_tags,
                },
                &post,
            )?;

            Ok(MutationEffect {
                event_type: EventType::new(EventType::IMPORT_APPLIED),
                primary: None,
                snapshot: None,
                affected: AffectedIds {
                    task_ids,
                    project_ids: created_project_ids,
                    tag_ids: created_tag_ids,
                    ..AffectedIds::default()
                },
                resync: ResyncScope::BOTH,
                task_activity: activity,
                summary_subject: Some(("import".into(), apply.fingerprint)),
                undo: Some(undo),
                mark_undone: None,
                uncomplete_outcome: None,
            })
        },
    )
}

/// Large imports already require a catalog resync; keep the internal undo material
/// complete, but do not advertise a partial list as the affected catalog.
pub(crate) fn import_event_tag_ids(ids: impl ExactSizeIterator<Item = TagId>) -> Vec<TagId> {
    if ids.len() > MAX_BULK_IDS {
        Vec::new()
    } else {
        ids.collect()
    }
}

/// Verify the historical oversized-list exception without rewriting event or receipt identities.
pub(crate) fn validate_legacy_import_tag_history(
    connection: &Connection,
    event: &CommittedEvent,
) -> Result<(), RepositoryError> {
    if event.affected.tag_ids.len() <= MAX_BULK_IDS {
        return Ok(());
    }
    let invalid = || RepositoryError::Storage("uncorroborated legacy import tag history".into());
    // Even when only a receipt remains, its event had to fit the production
    // event row. Each canonical UUID uses 36 bytes plus quotes and a separator.
    if event.affected.tag_ids.len() * 39 > crate::tx::EVENT_JSON_MAX_BYTES {
        return Err(invalid());
    }
    // Callers have already validated the shape and every other event field.
    let revision = revision_to_i64(event.revision)?;
    let operation_id = event.operation_id.to_string();
    let (subject_type, subject_id): (String, String) = connection
        .query_row(
            "SELECT subject_type, subject_id FROM activity
             WHERE revision = ?1 AND operation_id = ?2 AND kind = ?3 AND created_at = ?4",
            params![
                revision,
                operation_id,
                event.event_type.as_str(),
                event.occurred_at.to_string()
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(storage_error)?
        .ok_or_else(invalid)?;
    let (action, import) = match (subject_type.as_str(), event.primary.as_ref()) {
        ("import", None)
            if subject_id.len() == 64
                && subject_id
                    .bytes()
                    .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) =>
        {
            ("created", true)
        }
        ("operation", Some(primary)) if primary.id == subject_id => {
            let first_task = event
                .affected
                .task_ids
                .first()
                .ok_or_else(invalid)?
                .to_string();
            // Start with the indexed task audit and link to the exact predecessor.
            // Activity survives expiration of both source receipts and undo material.
            let (source_revision, preceding_action): (i64, String) = connection
                .query_row(
                    "SELECT t.revision, t.action
                     FROM task_activity t JOIN activity a ON a.revision = t.revision
                     WHERE t.task_id = ?1 AND t.revision < ?2 AND t.operation_id = ?3
                       AND a.operation_id = ?3
                       AND ((a.kind = 'import.applied' AND t.action = 'created' AND t.field = 'import')
                           OR (a.kind = 'operation.undone' AND t.action IN ('deleted', 'restored')))
                     ORDER BY t.revision DESC LIMIT 1",
                    params![first_task, revision, subject_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(storage_error)?
                .ok_or_else(invalid)?;
            let mut expected: HashSet<_> = event.affected.task_ids.iter().copied().collect();
            let mut statement = connection
                .prepare(
                    "SELECT t.task_id FROM task_activity t
                     WHERE t.revision = ?1 AND t.operation_id = ?2 AND t.action = ?3
                       AND EXISTS (
                         SELECT 1 FROM task_activity root JOIN activity origin ON origin.revision = root.revision
                         WHERE root.task_id = t.task_id AND root.revision <= t.revision
                           AND root.action = 'created' AND root.field = 'import'
                           AND origin.kind = 'import.applied' AND origin.operation_id = root.operation_id)",
                )
                .map_err(storage_error)?;
            let mut rows = statement
                .query(params![source_revision, subject_id, preceding_action])
                .map_err(storage_error)?;
            while let Some(row) = rows.next().map_err(storage_error)? {
                let id = TaskId::parse(
                    row.get_ref(0)
                        .map_err(storage_error)?
                        .as_str()
                        .map_err(storage_error)?,
                )
                .map_err(storage_error)?;
                if !expected.remove(&id) {
                    return Err(invalid());
                }
            }
            if !expected.is_empty() {
                return Err(invalid());
            }
            (
                if preceding_action == "deleted" {
                    "restored"
                } else {
                    "deleted"
                },
                false,
            )
        }
        _ => return Err(invalid()),
    };

    {
        let mut statement = connection
            .prepare(
                "SELECT operation_id, task_id, action, field FROM task_activity
                 WHERE revision = ?1 ORDER BY sequence",
            )
            .map_err(storage_error)?;
        let mut rows = statement.query([revision]).map_err(storage_error)?;
        for expected in &event.affected.task_ids {
            let row = rows.next().map_err(storage_error)?.ok_or_else(invalid)?;
            if row
                .get_ref(0)
                .map_err(storage_error)?
                .as_str()
                .map_err(storage_error)?
                != operation_id
                || TaskId::parse(
                    row.get_ref(1)
                        .map_err(storage_error)?
                        .as_str()
                        .map_err(storage_error)?,
                )
                .map_err(storage_error)?
                    != *expected
                || row
                    .get_ref(2)
                    .map_err(storage_error)?
                    .as_str()
                    .map_err(storage_error)?
                    != action
                || row
                    .get::<_, Option<String>>(3)
                    .map_err(storage_error)?
                    .as_deref()
                    != import.then_some("import")
            {
                return Err(invalid());
            }
        }
        if rows.next().map_err(storage_error)?.is_some() {
            return Err(invalid());
        }
    }

    // Old events may outlive requests, but retained requests must agree with the audit.
    #[derive(Deserialize)]
    struct LegacyRequest<'a> {
        op: &'a str,
        fingerprint: Option<&'a str>,
        source_operation_id: Option<&'a str>,
    }
    {
        let mut statement = connection
            .prepare("SELECT request_json FROM operation_receipts WHERE operation_id = ?1")
            .map_err(storage_error)?;
        let mut rows = statement.query([&operation_id]).map_err(storage_error)?;
        if let Some(row) = rows.next().map_err(storage_error)? {
            let json = row
                .get_ref(0)
                .map_err(storage_error)?
                .as_str()
                .map_err(storage_error)?;
            if json.len() > crate::tx::RECEIPT_MATERIAL_MAX_BYTES {
                return Err(invalid());
            }
            let request: LegacyRequest<'_> = serde_json::from_str(json).map_err(storage_error)?;
            let correct = if import {
                request.op == "apply_import" && request.fingerprint == Some(subject_id.as_str())
            } else {
                request.source_operation_id == Some(subject_id.as_str())
            };
            if !correct {
                return Err(invalid());
            }
        }
    }

    // If the inverse still exists, corroborate exact tag IDs, not just source shape.
    #[derive(Deserialize)]
    struct InverseTags<'a> {
        kind: &'a str,
        tags: Vec<InverseTag>,
    }
    #[derive(Deserialize)]
    struct InverseTag {
        id: TagId,
    }
    let mut statement = connection
        .prepare("SELECT inverse_json FROM operation_undo WHERE source_operation_id = ?1")
        .map_err(storage_error)?;
    let mut rows = statement.query([&operation_id]).map_err(storage_error)?;
    if let Some(row) = rows.next().map_err(storage_error)? {
        let json = row
            .get_ref(0)
            .map_err(storage_error)?
            .as_str()
            .map_err(storage_error)?;
        if json.len() > crate::tx::RECEIPT_MATERIAL_MAX_BYTES {
            return Err(invalid());
        }
        let inverse: InverseTags<'_> = serde_json::from_str(json).map_err(storage_error)?;
        let expected_kind = if action == "deleted" {
            "restore_import"
        } else {
            "delete_import"
        };
        if inverse.kind != expected_kind
            || !inverse
                .tags
                .iter()
                .map(|tag| tag.id)
                .eq(event.affected.tag_ids.iter().copied())
        {
            return Err(invalid());
        }
    }
    Ok(())
}

const EXPORT_PAGE_SIZE: usize = 128;

/// Serialize the complete transferable task set into a cleanup-owning staged file.
pub(crate) fn create_export(
    connection: &Connection,
    profile_dir: &Path,
    format: ExportFormat,
) -> Result<StagedFile, RepositoryError> {
    let transfer_dir = profile_dir.join("transfers");
    ensure_private_dir(&transfer_dir).map_err(storage_error)?;
    let extension = match format {
        ExportFormat::Json => "json",
        ExportFormat::Csv => "csv",
        ExportFormat::Markdown => "md",
    };
    let path = transfer_dir.join(format!(".export-{}.{}", TaskId::new().as_uuid(), extension));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&path).map_err(storage_error)?;
    if let Err(error) = set_private_file_permissions(&path) {
        let _ = fs::remove_file(&path);
        return Err(storage_error(error));
    }

    let result = {
        let mut writer = BufWriter::new(&mut file);
        match format {
            ExportFormat::Json => write_json_export(connection, &mut writer),
            ExportFormat::Csv => write_csv_export(connection, &mut writer),
            ExportFormat::Markdown => write_markdown_export(connection, &mut writer),
        }
        .and_then(|()| writer.flush().map_err(storage_error))
    }
    .and_then(|()| file.sync_all().map_err(storage_error));
    if let Err(error) = result {
        let _ = fs::remove_file(&path);
        return Err(error);
    }
    let len = file.metadata().map_err(storage_error)?.len();
    Ok(StagedFile::new(path, len))
}

fn write_json_export(
    connection: &Connection,
    writer: &mut impl Write,
) -> Result<(), RepositoryError> {
    writer
        .write_all(b"{\n  \"format\": \"junban_tasks\",\n  \"projects\": [")
        .map_err(storage_error)?;
    write_used_names(
        connection,
        writer,
        "SELECT DISTINCT p.name FROM projects p
         WHERE EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id) ORDER BY p.name",
    )?;
    writer
        .write_all(b"\n  ],\n  \"tags\": [")
        .map_err(storage_error)?;
    write_used_names(
        connection,
        writer,
        "SELECT DISTINCT g.name FROM tags g
         WHERE EXISTS (SELECT 1 FROM task_tags tt WHERE tt.tag_id = g.id) ORDER BY g.name",
    )?;
    writer
        .write_all(b"\n  ],\n  \"tasks\": [")
        .map_err(storage_error)?;

    let mut first = true;
    for_each_task_page(connection, |tasks, project_names, tag_names| {
        for task in tasks {
            if first {
                first = false;
            } else {
                writer.write_all(b",").map_err(storage_error)?;
            }
            writer.write_all(b"\n    ").map_err(storage_error)?;
            let entry = json_task_entry(task, project_names, tag_names);
            serde_json::to_writer(&mut *writer, &entry).map_err(storage_error)?;
        }
        Ok(())
    })?;
    writer
        .write_all(b"\n  ],\n  \"version\": 1\n}\n")
        .map_err(storage_error)
}

fn write_used_names(
    connection: &Connection,
    writer: &mut impl Write,
    sql: &str,
) -> Result<(), RepositoryError> {
    let mut statement = connection.prepare(sql).map_err(storage_error)?;
    let names = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(storage_error)?;
    let mut first = true;
    for name in names {
        if first {
            first = false;
        } else {
            writer.write_all(b",").map_err(storage_error)?;
        }
        writer.write_all(b"\n    ").map_err(storage_error)?;
        serde_json::to_writer(
            &mut *writer,
            &serde_json::json!({ "name": name.map_err(storage_error)? }),
        )
        .map_err(storage_error)?;
    }
    Ok(())
}

fn json_task_entry(
    task: &Task,
    project_names: &BTreeMap<ProjectId, String>,
    tag_names: &BTreeMap<TagId, String>,
) -> serde_json::Value {
    let mut entry = serde_json::Map::new();
    entry.insert(
        "title".into(),
        serde_json::Value::String(task.title.as_str().to_owned()),
    );
    if !task.description.is_empty() {
        entry.insert(
            "description".into(),
            serde_json::Value::String(task.description.as_str().to_owned()),
        );
    }
    if let Some(priority) = task.priority {
        entry.insert(
            "priority".into(),
            serde_json::Value::Number(priority.get().into()),
        );
    }
    if let Some(due) = task.due_date {
        entry.insert(
            "due_date".into(),
            serde_json::Value::String(due.to_string()),
        );
    }
    if let Some(name) = task.project_id.and_then(|id| project_names.get(&id)) {
        entry.insert("project".into(), serde_json::Value::String(name.clone()));
    }
    let names = task
        .tag_ids
        .iter()
        .filter_map(|id| tag_names.get(id).cloned())
        .map(serde_json::Value::String)
        .collect::<Vec<_>>();
    if !names.is_empty() {
        entry.insert("tags".into(), serde_json::Value::Array(names));
    }
    serde_json::Value::Object(entry)
}

fn write_csv_export(
    connection: &Connection,
    writer: &mut impl Write,
) -> Result<(), RepositoryError> {
    writer
        .write_all(CSV_TRANSFER_HEADER.as_bytes())
        .map_err(storage_error)?;
    for_each_task_page(connection, |tasks, project_names, tag_names| {
        for task in tasks {
            write_csv_transfer_task(writer, task, project_names, tag_names)
                .map_err(storage_error)?;
        }
        Ok(())
    })
}

fn write_markdown_export(
    connection: &Connection,
    writer: &mut impl Write,
) -> Result<(), RepositoryError> {
    writer
        .write_all(MARKDOWN_TRANSFER_HEADER.as_bytes())
        .map_err(storage_error)?;
    for_each_task_page(connection, |tasks, _, _| {
        for task in tasks {
            write_markdown_transfer_task(writer, task).map_err(storage_error)?;
        }
        Ok(())
    })
}

fn for_each_task_page(
    connection: &Connection,
    mut visit: impl FnMut(
        &[Task],
        &BTreeMap<ProjectId, String>,
        &BTreeMap<TagId, String>,
    ) -> Result<(), RepositoryError>,
) -> Result<(), RepositoryError> {
    // One ordered cursor, not an OFFSET and a sort of the workspace for every page.
    // LIMIT -1 keeps the ordered key scan separate from fetching descriptions.
    let sql = format!(
        "SELECT {TASK_COLUMNS}
         FROM (SELECT rowid AS rid, sort_order, id FROM tasks ORDER BY sort_order, id LIMIT -1) page
         CROSS JOIN tasks t ON t.rowid = page.rid ORDER BY page.sort_order, page.id"
    );
    let mut statement = connection.prepare(&sql).map_err(storage_error)?;
    let mut rows = statement.query([]).map_err(storage_error)?;
    let mut tasks = Vec::with_capacity(EXPORT_PAGE_SIZE);
    loop {
        tasks.clear();
        while tasks.len() < EXPORT_PAGE_SIZE {
            let Some(row) = rows.next().map_err(storage_error)? else {
                break;
            };
            tasks.push(task_from_row(row).map_err(storage_error)?);
        }
        if tasks.is_empty() {
            return Ok(());
        }
        // Preserve all formats' fail-closed decoding of linked project and tag
        // rows, even when the rendered format doesn't print their names.
        let project_names = load_page_project_names(connection, &tasks)?;
        let tag_names = load_page_tag_data(connection, &mut tasks)?;
        visit(&tasks, &project_names, &tag_names)?;
        if tasks.len() < EXPORT_PAGE_SIZE {
            return Ok(());
        }
    }
}

fn load_page_project_names(
    connection: &Connection,
    tasks: &[Task],
) -> Result<BTreeMap<ProjectId, String>, RepositoryError> {
    let ids = tasks
        .iter()
        .filter_map(|task| task.project_id)
        .collect::<BTreeSet<_>>();
    if ids.is_empty() {
        return Ok(BTreeMap::new());
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!("SELECT id, name FROM projects WHERE id IN ({placeholders})");
    let values = ids.iter().map(ToString::to_string).collect::<Vec<_>>();
    let mut statement = connection.prepare(&sql).map_err(storage_error)?;
    let rows = statement
        .query_map(rusqlite::params_from_iter(&values), |row| {
            let id: String = row.get(0)?;
            let name: String = row.get(1)?;
            Ok((
                ProjectId::parse(&id).map_err(crate::rows::invalid_sql)?,
                name,
            ))
        })
        .map_err(storage_error)?;
    rows.collect::<Result<BTreeMap<_, _>, _>>()
        .map_err(storage_error)
}

fn load_page_tag_data(
    connection: &Connection,
    tasks: &mut [Task],
) -> Result<BTreeMap<TagId, String>, RepositoryError> {
    if tasks.is_empty() {
        return Ok(BTreeMap::new());
    }
    let placeholders = vec!["?"; tasks.len()].join(",");
    let sql = format!(
        "SELECT tt.task_id, tt.tag_id, g.name
         FROM task_tags tt JOIN tags g ON g.id = tt.tag_id
         WHERE tt.task_id IN ({placeholders}) ORDER BY tt.task_id, tt.rowid"
    );
    let values = tasks
        .iter()
        .map(|task| task.id.to_string())
        .collect::<Vec<_>>();
    let mut statement = connection.prepare(&sql).map_err(storage_error)?;
    let rows = statement
        .query_map(rusqlite::params_from_iter(&values), |row| {
            let task_id: String = row.get(0)?;
            let tag_id: String = row.get(1)?;
            let name: String = row.get(2)?;
            Ok((
                TaskId::parse(&task_id).map_err(crate::rows::invalid_sql)?,
                TagId::parse(&tag_id).map_err(crate::rows::invalid_sql)?,
                name,
            ))
        })
        .map_err(storage_error)?;
    let mut names = BTreeMap::new();
    let mut tags_by_task: HashMap<TaskId, Vec<TagId>> = HashMap::new();
    for row in rows {
        let (task_id, tag_id, name) = row.map_err(storage_error)?;
        tags_by_task.entry(task_id).or_default().push(tag_id);
        names.insert(tag_id, name);
    }
    for task in tasks {
        task.tag_ids = tags_by_task.remove(&task.id).unwrap_or_default();
    }
    Ok(names)
}

fn mapping_table(pairs: &[(String, String)]) -> HashMap<&str, &str> {
    let mut map = HashMap::with_capacity(pairs.len());
    for (from, to) in pairs {
        let from = from.trim();
        let to = to.trim();
        if !from.is_empty() && !to.is_empty() {
            map.insert(from, to);
        }
    }
    map
}

fn ensure_project_named(
    tx: &Connection,
    name: &str,
    now: Timestamp,
) -> Result<(ProjectId, bool), RepositoryError> {
    let existing: Option<String> = tx
        .query_row(
            "SELECT id FROM projects WHERE lower(name) = lower(?1) LIMIT 1",
            [name],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    if let Some(id) = existing {
        return Ok((ProjectId::parse(&id).map_err(storage_error)?, false));
    }
    let entity_name = EntityName::new(name.to_owned()).map_err(validation)?;
    let color = HexColor::new(IMPORT_DEFAULT_COLOR.to_owned()).map_err(validation)?;
    let project = Project::new(ProjectId::new(), entity_name, color, now);
    tx.execute(
        "INSERT INTO projects(id,name,color,icon,parent_id,favorite,archived,view_style,sort_order,created_at,updated_at)
         VALUES (?1,?2,?3,NULL,NULL,0,0,'list',?4,?5,?6)",
        params![
            project.id.to_string(),
            project.name.as_str(),
            project.color.as_str(),
            project.sort_order.get(),
            project.created_at.to_string(),
            project.updated_at.to_string(),
        ],
    )
    .map_err(storage_error)?;
    Ok((project.id, true))
}

fn ensure_tag_named(
    tx: &Connection,
    name: &str,
    now: Timestamp,
) -> Result<(TagId, bool), RepositoryError> {
    let normalized = normalize_tag_name(name);
    let existing: Option<String> = tx
        .query_row(
            "SELECT id FROM tags WHERE name_normalized = ?1",
            [normalized.as_str()],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    if let Some(id) = existing {
        return Ok((TagId::parse(&id).map_err(storage_error)?, false));
    }
    let tag_name = TagName::new(name.to_owned()).map_err(validation)?;
    let color = HexColor::new(IMPORT_DEFAULT_COLOR.to_owned()).map_err(validation)?;
    let tag = Tag::new(TagId::new(), tag_name, color, now);
    tx.execute(
        "INSERT INTO tags(id,name,name_normalized,color,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6)",
        params![
            tag.id.to_string(),
            tag.name.as_str(),
            normalize_tag_name(tag.name.as_str()),
            tag.color.as_str(),
            tag.created_at.to_string(),
            tag.updated_at.to_string(),
        ],
    )
    .map_err(storage_error)?;
    Ok((tag.id, true))
}

fn map_transfer(error: junban_domain::TransferError) -> RepositoryError {
    match error {
        junban_domain::TransferError::ValidationError(error) => RepositoryError::Validation(error),
        junban_domain::TransferError::UnsupportedFormat => {
            RepositoryError::Validation(junban_domain::ValidationError::Invalid {
                field: "format",
                reason: "unsupported transfer format",
            })
        }
        junban_domain::TransferError::ParseError { .. } => {
            RepositoryError::Validation(junban_domain::ValidationError::Invalid {
                field: "content",
                reason: "invalid transfer content",
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ProfileOwner;
    use junban_app::Repository;
    use junban_domain::{OperationId, SortOrder, TaskTitle, content_fingerprint};
    use std::path::PathBuf;

    struct TempDir(PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn repository() -> (TempDir, ProfileOwner, crate::SqliteRepository) {
        let path = crate::temp_profile();
        let owner = ProfileOwner::open(&path).unwrap();
        let repository = owner.repository();
        (TempDir(path), owner, repository)
    }

    fn operation_id() -> OperationId {
        OperationId::parse(&uuid::Uuid::new_v4().to_string()).unwrap()
    }

    fn apply(content: String) -> TransferApply {
        TransferApply {
            format: TransferFormat::Json,
            fingerprint: content_fingerprint(&content),
            content,
            project_name_mapping: Vec::new(),
            tag_name_mapping: Vec::new(),
        }
    }

    #[tokio::test]
    async fn native_markdown_import_accepts_blank_separators_but_not_malformed_tasks() {
        let (_dir, _owner, repo) = repository();
        let format = TransferFormat::Markdown;
        let first = format!("{MARKDOWN_TRANSFER_HEADER}- [ ] First\n  notes\n  \n\n");
        assert!(matches!(
            repo.preview_import(format, format!("{first}not a checklist item\n"))
                .await,
            Err(RepositoryError::Validation(_))
        ));
        let content = format!("{first}- [ ] Second\n");
        let preview = repo.preview_import(format, content.clone()).await.unwrap();
        assert_eq!(preview.drafts[1].line, 6);
        let request = TransferApply {
            format,
            content,
            fingerprint: preview.content_fingerprint,
            project_name_mapping: vec![],
            tag_name_mapping: vec![],
        };
        let result = repo
            .apply_import(operation_id(), request, Timestamp::now())
            .await
            .unwrap();
        let ids = result.event.affected.task_ids;
        assert_eq!(ids.len(), 2);
        let first = repo.get_task(ids[0]).await.unwrap();
        assert_eq!(first.title.as_str(), "First");
        assert_eq!(first.description.as_str(), "notes\n");
        assert_eq!(
            repo.get_task(ids[1]).await.unwrap().title.as_str(),
            "Second"
        );
    }

    #[tokio::test]
    async fn import_keeps_input_order_without_reusing_existing_sibling_ranks() {
        let (_dir, _owner, repo) = repository();
        let now = Timestamp::now();
        let existing = TaskId::new();
        for (id, rank) in [(existing, 0), (TaskId::new(), 4)] {
            let mut draft = TaskDraft::new(TaskTitle::new("Existing").unwrap());
            draft.sort_order = SortOrder::new(rank);
            repo.create_task(operation_id(), id, draft, now)
                .await
                .unwrap();
        }
        let content = r#"{"tasks":[{"title":"First import"},{"title":"Second import"}]}"#;
        let result = repo
            .apply_import(operation_id(), apply(content.to_owned()), now)
            .await
            .unwrap();
        let ids = result.event.affected.task_ids;
        assert_eq!(ids.len(), 2);
        for (id, (title, rank)) in ids
            .into_iter()
            .zip([("First import", 5), ("Second import", 6)])
        {
            let task = repo.get_task(id).await.unwrap();
            assert_eq!(task.title.as_str(), title);
            assert_eq!(task.sort_order.get(), rank);
        }
        assert_eq!(repo.get_task(existing).await.unwrap().sort_order.get(), 0);
    }

    #[tokio::test]
    async fn import_undo_removes_only_import_owned_catalog_resources() {
        let (_dir, _owner, repo) = repository();
        let content = r#"{"tasks":[{"title":"Imported","project":"Imported Project","tags":["Imported Tag"]}]}"#.to_owned();
        let imported = repo
            .apply_import(operation_id(), apply(content), Timestamp::now())
            .await
            .unwrap();
        let task_id = imported.event.affected.task_ids[0];
        assert_eq!(repo.list_catalog().await.unwrap().projects.len(), 1);
        assert_eq!(repo.list_catalog().await.unwrap().tags.len(), 1);

        repo.undo(
            imported.event.operation_id,
            operation_id(),
            Timestamp::now(),
        )
        .await
        .unwrap();
        assert!(matches!(
            repo.get_task(task_id).await,
            Err(RepositoryError::NotFound)
        ));
        let catalog = repo.list_catalog().await.unwrap();
        assert!(catalog.projects.is_empty());
        assert!(catalog.tags.is_empty());
    }

    #[tokio::test]
    async fn import_undo_rejects_reused_catalog_resource_without_partial_deletion() {
        let (_dir, _owner, repo) = repository();
        let content = r#"{"tasks":[{"title":"Imported","project":"Shared"}]}"#.to_owned();
        let imported = repo
            .apply_import(operation_id(), apply(content), Timestamp::now())
            .await
            .unwrap();
        let imported_task_id = imported.event.affected.task_ids[0];
        let project_id = imported.event.affected.project_ids[0];
        let mut draft = TaskDraft::new(TaskTitle::new("Later task").unwrap());
        draft.project_id = Some(project_id);
        let later_id = TaskId::new();
        repo.create_task(operation_id(), later_id, draft, Timestamp::now())
            .await
            .unwrap();

        let error = repo
            .undo(
                imported.event.operation_id,
                operation_id(),
                Timestamp::now(),
            )
            .await
            .unwrap_err();
        assert!(matches!(error, RepositoryError::Conflict));
        assert!(repo.get_task(imported_task_id).await.is_ok());
        assert!(repo.get_task(later_id).await.is_ok());
        assert_eq!(repo.list_catalog().await.unwrap().projects.len(), 1);
    }

    #[tokio::test]
    async fn import_late_catalog_validation_failure_is_atomic() {
        let (_dir, _owner, repo) = repository();
        let invalid_name = "z".repeat(300);
        let content = format!(
            r#"{{"tasks":[{{"title":"First","project":"A valid project"}},{{"title":"Second","project":"{invalid_name}"}}]}}"#
        );
        let error = repo
            .apply_import(operation_id(), apply(content), Timestamp::now())
            .await
            .unwrap_err();
        assert!(matches!(error, RepositoryError::Validation(_)));
        let catalog = repo.list_catalog().await.unwrap();
        assert!(catalog.projects.is_empty());
    }

    #[tokio::test]
    async fn transfer_event_tags_at_limit_and_overflow_replay_exactly() {
        for count in [MAX_BULK_IDS, MAX_BULK_IDS + 1] {
            let (_dir, _owner, repo) = repository();
            let input = apply(tagged_tasks(count));
            let now = Timestamp::now();
            let operation = operation_id();
            let first = repo
                .apply_import(operation, input.clone(), now)
                .await
                .unwrap();
            let retry = repo.apply_import(operation, input, now).await.unwrap();
            assert!(first.newly_committed);
            assert!(!retry.newly_committed);
            assert_eq!(first.event, retry.event);
            assert_eq!(first.event.resync, ResyncScope::BOTH);
            let expected_affected = if count == MAX_BULK_IDS { count } else { 0 };
            assert_eq!(first.event.affected.tag_ids.len(), expected_affected);
            assert_eq!(repo.list_catalog().await.unwrap().tags.len(), count);
            let undo = repo.undo(operation, operation_id(), now).await.unwrap();
            assert_eq!(undo.event.affected.tag_ids.len(), expected_affected);
            assert!(repo.list_catalog().await.unwrap().tags.is_empty());
            let redo = repo
                .undo(undo.event.operation_id, operation_id(), now)
                .await
                .unwrap();
            assert_eq!(redo.event.affected.tag_ids.len(), expected_affected);
            assert_eq!(repo.list_catalog().await.unwrap().tags.len(), count);
            repo.create_backup().await.unwrap();
        }
    }

    #[tokio::test]
    async fn transfer_historic_import_and_undo_survive_backup_restore_and_replay() {
        let (dir, owner, source) = repository();
        let input = apply(tagged_tasks(MAX_BULK_IDS + 1));
        let now = Timestamp::now();
        let imported = source
            .apply_import(operation_id(), input.clone(), now)
            .await
            .unwrap();
        let import_id = imported.event.operation_id;
        let undo = source
            .undo(imported.event.operation_id, operation_id(), now)
            .await
            .unwrap();
        drop(source);
        drop(owner);

        // A prior release persisted the entire created tag list in both event and receipt.
        let connection = Connection::open(dir.0.join(crate::DATABASE_FILE)).unwrap();
        for mutation in [imported, undo.clone()] {
            expand_to_historic_import_event(&connection, mutation);
        }
        // Event retention can drop the original event while its receipt still replays.
        connection
            .execute("DELETE FROM events WHERE revision = 1", [])
            .unwrap();
        drop(connection);

        let owner = ProfileOwner::open(&dir.0).unwrap();
        let source = owner.repository();
        let backup = source.create_backup().await.unwrap();
        drop(source);
        drop(owner);
        let connection = Connection::open(dir.0.join(crate::DATABASE_FILE)).unwrap();
        // Receipt expiry can independently drop inverse data while the undo event stays.
        connection
            .execute_batch("DELETE FROM operation_undo; DELETE FROM operation_receipts;")
            .unwrap();
        drop(connection);
        let owner = ProfileOwner::open(&dir.0).unwrap();
        let source = owner.repository();
        let expired_backup = source.create_backup().await.unwrap();
        source.prepare_restore(expired_backup).await.unwrap();
        drop(source);
        drop(owner);
        let connection = Connection::open(dir.0.join(crate::DATABASE_FILE)).unwrap();
        connection
            .execute(
                "UPDATE task_activity SET field = NULL WHERE revision = 1 AND sequence = 0",
                [],
            )
            .unwrap();
        drop(connection);
        let owner = ProfileOwner::open(&dir.0).unwrap();
        assert!(matches!(
            owner.repository().create_backup().await,
            Err(RepositoryError::Storage(message)) if message.contains("uncorroborated legacy import")
        ));
        let (_restored_dir, _restored_owner, restored) = repository();
        let candidate = restored.prepare_restore(backup).await.unwrap();
        restored.restore_backup(candidate).await.unwrap();
        let replay = restored.apply_import(import_id, input, now).await.unwrap();
        assert!(!replay.newly_committed);
        assert_eq!(replay.event.affected.tag_ids.len(), MAX_BULK_IDS + 1);
        let undo_replay = restored
            .undo(replay.event.operation_id, undo.event.operation_id, now)
            .await
            .unwrap();
        assert!(!undo_replay.newly_committed);
        assert_eq!(
            undo_replay.event.affected.tag_ids,
            replay.event.affected.tag_ids
        );
        let redo = restored
            .undo(undo.event.operation_id, operation_id(), now)
            .await
            .unwrap();
        assert!(redo.event.affected.tag_ids.is_empty());
        assert_eq!(
            restored.list_catalog().await.unwrap().tags.len(),
            MAX_BULK_IDS + 1
        );
        restored.create_backup().await.unwrap();
    }

    fn tagged_tasks(count: usize) -> String {
        let names: Vec<_> = (0..count).map(|index| format!("Tag {index:04}")).collect();
        let tasks: Vec<_> = names
            .chunks(junban_domain::MAX_TAGS_PER_TASK)
            .enumerate()
            .map(
                |(index, tags)| serde_json::json!({"title": format!("Task {index}"), "tags": tags}),
            )
            .collect();
        serde_json::to_string(&tasks).unwrap()
    }

    fn expand_to_historic_import_event(connection: &Connection, mut mutation: CommittedMutation) {
        let operation = mutation.event.operation_id.to_string();
        let inverse: String = connection
            .query_row(
                "SELECT inverse_json FROM operation_undo WHERE source_operation_id = ?1",
                [&operation],
                |row| row.get(0),
            )
            .unwrap();
        let inverse: Inverse = serde_json::from_str(&inverse).unwrap();
        let tags = match inverse {
            Inverse::DeleteImport { tags, .. } | Inverse::RestoreImport { tags, .. } => tags,
            other => panic!("expected import inverse, got {other:?}"),
        };
        mutation.event.affected.tag_ids = tags.into_iter().map(|tag| tag.id).collect();
        connection
            .execute(
                "UPDATE events SET event_json = ?1 WHERE operation_id = ?2",
                params![canonical_json(&mutation.event).unwrap(), operation],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE operation_receipts SET response_json = ?1 WHERE operation_id = ?2",
                params![canonical_json(&mutation).unwrap(), operation],
            )
            .unwrap();
    }

    #[tokio::test]
    async fn transfer_uses_only_source_names_for_swap_and_chain_mappings() {
        let (_dir, _owner, repo) = repository();
        let mut input = apply(
            r#"[
                {"title":"A","project":"A","tags":["X"]},
                {"title":"B","project":"B","tags":["Y"]},
                {"title":"C","project":"C","tags":["Z"]}
            ]"#
            .into(),
        );
        input.project_name_mapping = vec![("A".into(), "B".into()), ("B".into(), "A".into())];
        input.tag_name_mapping = vec![("Y".into(), "X".into()), ("Z".into(), "Y".into())];
        let imported = repo
            .apply_import(operation_id(), input, Timestamp::now())
            .await
            .unwrap();
        let catalog = repo.list_catalog().await.unwrap();
        for (index, (project, tag)) in [("B", "X"), ("A", "X"), ("C", "Y")].into_iter().enumerate()
        {
            let task = repo
                .get_task(imported.event.affected.task_ids[index])
                .await
                .unwrap();
            let assigned_project = catalog
                .projects
                .iter()
                .find(|p| Some(p.id) == task.project_id)
                .unwrap();
            let assigned_tag = catalog
                .tags
                .iter()
                .find(|t| task.tag_ids == [t.id])
                .unwrap();
            assert_eq!(assigned_project.name.as_str(), project);
            assert_eq!(assigned_tag.name.as_str(), tag);
        }
    }

    #[tokio::test]
    async fn transfer_rejects_unreadable_linked_metadata_without_leaking_partial_exports() {
        let (dir, _owner, repo) = repository();
        repo.apply_import(
            operation_id(),
            apply(r#"[{"title":"Tagged task","tags":["Assigned"]}]"#.into()),
            Timestamp::now(),
        )
        .await
        .unwrap();
        repo.execute_batch("UPDATE tags SET name = x'ff'".into())
            .await
            .unwrap();
        for format in [
            ExportFormat::Json,
            ExportFormat::Csv,
            ExportFormat::Markdown,
        ] {
            assert!(matches!(
                repo.create_export(format).await,
                Err(RepositoryError::Storage(_))
            ));
            assert!(
                fs::read_dir(dir.0.join("transfers"))
                    .unwrap()
                    .next()
                    .is_none()
            );
        }
    }

    #[tokio::test]
    async fn transfer_paged_native_exports_reimport_lossless_text_tags_and_fields() {
        let (_dir, _owner, repo) = repository();
        let now = Timestamp::from_second(1_700_000_000).unwrap();
        let seed: Vec<_> = (0..=EXPORT_PAGE_SIZE)
            .map(|index| {
                let tags: &[&str] = match index {
                    0 => &["First row only"],
                    EXPORT_PAGE_SIZE => &["Home, work", "Keep; together", "Quotes \" and \\"],
                    _ => &[],
                };
                let mut entry =
                    serde_json::json!({"title": format!("Seed {index:03}"), "tags": tags});
                if index == EXPORT_PAGE_SIZE {
                    entry["project"] = "Garden, north \"bed\"".into();
                }
                entry
            })
            .collect();
        let seeded = repo
            .apply_import(
                operation_id(),
                apply(serde_json::to_string(&seed).unwrap()),
                now,
            )
            .await
            .unwrap();
        let title = " Multiline \\ title\r\n日本語 ";
        let description = "  first\r\n\n- [x] a literal checklist\n  indented notes\n\n";
        let last_id = *seeded.event.affected.task_ids.last().unwrap();
        repo.patch_task(
            operation_id(),
            last_id,
            junban_app::TaskPatch {
                title: Some(TaskTitle::new(title).unwrap()),
                description: Some(junban_domain::MarkdownText::new(description).unwrap()),
                priority: Some(Some(junban_domain::Priority::new(3).unwrap())),
                due_date: Some(Some("2026-08-01".parse().unwrap())),
                ..Default::default()
            },
            now,
        )
        .await
        .unwrap();

        for (export, format) in [
            (ExportFormat::Json, TransferFormat::Json),
            (ExportFormat::Csv, TransferFormat::Csv),
            (ExportFormat::Markdown, TransferFormat::Markdown),
        ] {
            let artifact = repo.create_export(export).await.unwrap();
            let mut input = apply(fs::read_to_string(artifact.path()).unwrap());
            input.format = format;
            let (_new_dir, _new_owner, target) = repository();
            let applied = target
                .apply_import(operation_id(), input, Timestamp::now())
                .await
                .unwrap();
            assert_eq!(applied.event.affected.task_ids.len(), EXPORT_PAGE_SIZE + 1);
            // The project moves its task within the export order, so find tasks by title.
            let mut by_title = BTreeMap::new();
            for id in &applied.event.affected.task_ids {
                let task = target.get_task(*id).await.unwrap();
                by_title.insert(task.title.as_str().to_owned(), task);
            }
            let task = &by_title[title];
            assert_eq!(task.description.as_str(), description);
            let catalog = target.list_catalog().await.unwrap();
            let first = &by_title["Seed 000"];
            assert!(by_title["Seed 001"].tag_ids.is_empty());
            let names: BTreeSet<_> = catalog
                .tags
                .iter()
                .filter(|tag| task.tag_ids.contains(&tag.id))
                .map(|tag| tag.name.as_str())
                .collect();
            match format {
                TransferFormat::Csv | TransferFormat::Json => {
                    assert_eq!(task.priority.map(|priority| priority.get()), Some(3));
                    assert_eq!(task.due_date, Some("2026-08-01".parse().unwrap()));
                    let project = catalog
                        .projects
                        .iter()
                        .find(|project| Some(project.id) == task.project_id)
                        .unwrap();
                    assert_eq!(project.name.as_str(), "Garden, north \"bed\"");
                    assert_eq!(first.project_id, None);
                    let first_tag = catalog
                        .tags
                        .iter()
                        .find(|tag| tag.name.as_str() == "First row only")
                        .unwrap();
                    assert_eq!(first.tag_ids, [first_tag.id]);
                    assert_eq!(
                        names,
                        BTreeSet::from(["Home, work", "Keep; together", "Quotes \" and \\"])
                    );
                }
                TransferFormat::Markdown => assert!(names.is_empty()),
                _ => unreachable!(),
            }
        }
    }

    #[tokio::test]
    async fn transfer_decoder_limit_never_partially_applies() {
        let (_dir, _owner, repo) = repository();
        let inputs = [
            (
                TransferFormat::Csv,
                format!("{CSV_TRANSFER_HEADER}One,,,,Project,[]\nTwo,,,,Project,[],extra\n"),
            ),
            (
                TransferFormat::Json,
                format!(
                    r#"[{{"title":"One","project":"Project"}},{{"title":"Two","extra":{}0{}}}]"#,
                    "[".repeat(40),
                    "]".repeat(40)
                ),
            ),
        ];
        for (format, content) in inputs {
            let mut input = apply(content);
            input.format = format;
            assert!(matches!(
                repo.apply_import(operation_id(), input, Timestamp::now())
                    .await,
                Err(RepositoryError::Validation(_))
            ));
            assert_eq!(repo.get_sync_state().await.unwrap().revision, 0);
            assert!(repo.list_catalog().await.unwrap().projects.is_empty());
        }
    }

    #[tokio::test]
    async fn todoist_import_bounds_catalog_expansion_and_deduplicates_labels() {
        let (_dir, _owner, repo) = repository();
        let format = TransferFormat::TodoistJson;
        let sample = r#"{
            "projects":[{"id":"p","name":"Work"}],
            "labels":[{"id":1,"name":"Focus"}],
            "items":[{"content":"Task","project_id":"p","labels":[1,"1","Focus"]}]
        }"#;
        let preview = repo.preview_import(format, sample.into()).await.unwrap();
        assert_eq!(preview.drafts[0].project_name.as_deref(), Some("Work"));
        assert_eq!(preview.drafts[0].tag_names, ["Focus"]);
        let long_label = serde_json::json!({
            "labels": [{"id": 1, "name": "x".repeat(junban_domain::MAX_TAG_NAME_CHARS + 1)}],
            "items": [{"content": "Task", "labels": [1]}]
        })
        .to_string();
        assert_eq!(
            repo.preview_import(format, long_label).await,
            Err(RepositoryError::Validation(
                junban_domain::ValidationError::TooLong {
                    field: "tag_name",
                    max: junban_domain::MAX_TAG_NAME_CHARS,
                }
            ))
        );

        let labels = (0..45)
            .map(|id| serde_json::json!({"id": id, "name": format!("{id:02}{}", "🗂".repeat(98))}))
            .collect::<Vec<_>>();
        let ids = (0..labels.len()).collect::<Vec<_>>();
        let task = serde_json::json!({"content": "Task", "labels": ids});
        let content =
            serde_json::json!({"labels": labels, "items": vec![task; MAX_BULK_IDS]}).to_string();
        let preview_error = repo
            .preview_import(format, content.clone())
            .await
            .unwrap_err();
        assert!(matches!(
            preview_error,
            RepositoryError::Validation(junban_domain::ValidationError::Invalid {
                field: "content",
                reason,
            }) if reason.contains("expanded Todoist")
        ));
        let mut input = apply(content);
        input.format = format;
        assert_eq!(
            repo.apply_import(operation_id(), input, Timestamp::now())
                .await,
            Err(preview_error)
        );
        assert_eq!(repo.get_sync_state().await.unwrap().revision, 0);
        assert!(repo.list_catalog().await.unwrap().tags.is_empty());
    }
}

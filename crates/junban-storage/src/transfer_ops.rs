//! Import preview and atomic apply for transfer formats.

use std::collections::HashMap;

use jiff::Timestamp;
use junban_app::{AffectedIds, CommittedMutation, EventType, RepositoryError, ResyncScope};
use junban_domain::{
    EntityName, HexColor, MAX_BULK_IDS, OperationId, Project, ProjectId, SortOrder, Tag, TagId,
    TagName, Task, TaskActivityAction, TaskDraft, TaskId, TransferApply, TransferFormat,
    TransferPreview, draft_to_task_fields, preview_transfer,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;

use crate::helpers::{validate_task_refs, validation};
use crate::ops_types::{Inverse, post_from_tasks, undo_pair};
use crate::rows::{field_activity, insert_task, load_task, normalize_tag_name, storage_error};
use crate::tx::{MutationEffect, canonical_json, mutate};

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
            if preview.drafts.len() > MAX_BULK_IDS {
                return Err(RepositoryError::OperationTooLarge);
            }

            let project_map = mapping_table(&apply.project_name_mapping);
            let tag_map = mapping_table(&apply.tag_name_mapping);

            let mut project_ids_by_name: HashMap<String, ProjectId> = HashMap::new();
            let mut created_project_ids = Vec::new();
            for original in &preview.project_names {
                let resolved = project_map
                    .get(original.as_str())
                    .map(String::as_str)
                    .unwrap_or(original.as_str());
                let (id, created) = ensure_project_named(tx, resolved, now)?;
                project_ids_by_name.insert(original.clone(), id);
                // Also index by resolved name so drafts that already carry the mapped name work.
                project_ids_by_name.insert(resolved.to_owned(), id);
                if created {
                    created_project_ids.push(id);
                }
            }

            let mut tag_ids_by_name: HashMap<String, TagId> = HashMap::new();
            let mut created_tag_ids = Vec::new();
            for original in &preview.tag_names {
                let resolved = tag_map
                    .get(original.as_str())
                    .map(String::as_str)
                    .unwrap_or(original.as_str());
                let (id, created) = ensure_tag_named(tx, resolved, now)?;
                tag_ids_by_name.insert(original.clone(), id);
                tag_ids_by_name.insert(resolved.to_owned(), id);
                if created {
                    created_tag_ids.push(id);
                }
            }

            let mut created_tasks = Vec::with_capacity(preview.drafts.len());
            let mut activity = Vec::with_capacity(preview.drafts.len());
            for (index, draft) in preview.drafts.iter().enumerate() {
                let (title, description, priority, due_date) =
                    draft_to_task_fields(draft).map_err(map_transfer)?;
                let project_id = draft
                    .project_name
                    .as_ref()
                    .map(|name| name.trim())
                    .filter(|name| !name.is_empty())
                    .and_then(|name| {
                        let resolved = project_map.get(name).map(String::as_str).unwrap_or(name);
                        project_ids_by_name
                            .get(name)
                            .or_else(|| project_ids_by_name.get(resolved))
                            .copied()
                    });
                let mut tag_ids = Vec::new();
                for name in &draft.tag_names {
                    let trimmed = name.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let resolved = tag_map.get(trimmed).map(String::as_str).unwrap_or(trimmed);
                    if let Some(id) = tag_ids_by_name
                        .get(trimmed)
                        .or_else(|| tag_ids_by_name.get(resolved))
                        .copied()
                        && !tag_ids.contains(&id)
                    {
                        tag_ids.push(id);
                    }
                }

                let mut task_draft = TaskDraft::new(title);
                task_draft.description = description;
                task_draft.priority = priority;
                task_draft.due_date = due_date;
                task_draft.project_id = project_id;
                task_draft.tag_ids = tag_ids;
                task_draft.sort_order = SortOrder::new(i64::try_from(index).unwrap_or(i64::MAX));

                let task_id = TaskId::new();
                let task =
                    Task::from_draft(task_id, task_draft, now, revision).map_err(validation)?;
                validate_task_refs(tx, &task)?;
                insert_task(tx, &task)?;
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

            if created_tasks.len() > MAX_BULK_IDS {
                return Err(RepositoryError::OperationTooLarge);
            }

            let task_ids: Vec<TaskId> = created_tasks.iter().map(|task| task.id).collect();
            let undo = undo_pair(
                &Inverse::DeleteTasks {
                    task_ids: task_ids.clone(),
                },
                &post_from_tasks(created_tasks),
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
                summary_subject: Some(("import".into(), apply.fingerprint.clone())),
                undo: Some(undo),
                mark_undone: None,
                uncomplete_outcome: None,
            })
        },
    )
}

/// Load every task ordered for deterministic export.
pub(crate) fn list_export_tasks(connection: &Connection) -> Result<Vec<Task>, RepositoryError> {
    let tx = connection.unchecked_transaction().map_err(storage_error)?;
    let mut statement = tx
        .prepare("SELECT id FROM tasks ORDER BY sort_order, id")
        .map_err(storage_error)?;
    let ids = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(storage_error)?;
    let mut tasks = Vec::new();
    for id in ids {
        let id = id.map_err(storage_error)?;
        let task_id = TaskId::parse(&id).map_err(storage_error)?;
        tasks.push(load_task(&tx, task_id)?);
    }
    Ok(tasks)
}

fn mapping_table(pairs: &[(String, String)]) -> HashMap<String, String> {
    let mut map = HashMap::with_capacity(pairs.len());
    for (from, to) in pairs {
        let from = from.trim();
        let to = to.trim();
        if !from.is_empty() && !to.is_empty() {
            map.insert(from.to_owned(), to.to_owned());
        }
    }
    map
}

fn ensure_project_named(
    tx: &Transaction<'_>,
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
    tx: &Transaction<'_>,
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

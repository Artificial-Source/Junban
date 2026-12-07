//! Canonical persisted event and resource snapshot validation.

use crate::plugin_validation;
use crate::rows::storage_error;
use junban_app::{CommittedEvent, EventType, RepositoryError, ResourceSnapshot, ResourceType};
use junban_domain::{
    ActualMinutes, AiApprovalId, AiMemoryId, AiSessionId, CommentBody, CommentId, DreadLevel,
    EntityName, EstimatedMinutes, HexColor, MarkdownText, MonthlyAnchorDay, OperationId, Priority,
    ProjectId, RecurrenceRule, SavedFilterId, SectionId, TagId, TagName, Task, TaskId, TaskStatus,
    TaskTitle, TemplateId, TimeBlock, TimeBlockId, TimeSlot, TimeSlotId, TimeZoneName,
    validate_task_tags,
};

pub(crate) fn parse_canonical_ai_id<T: ToString>(
    raw: &str,
    parse: impl FnOnce(&str) -> Result<T, junban_domain::ValidationError>,
) -> Result<T, RepositoryError> {
    let parsed = parse(raw).map_err(storage_error)?;
    if parsed.to_string() != raw {
        return Err(RepositoryError::Storage(
            "AI ID is not canonical".to_owned(),
        ));
    }
    Ok(parsed)
}

pub(crate) fn validate_event_type(raw: &str) -> Result<(), RepositoryError> {
    if matches!(
        raw,
        EventType::TASK_CREATED
            | EventType::TASK_UPDATED
            | EventType::TASK_COMPLETED
            | EventType::TASK_UNCOMPLETED
            | EventType::TASK_CANCELLED
            | EventType::TASK_REOPENED
            | EventType::TASK_DELETED
            | EventType::TASK_MOVED
            | EventType::TASK_REORDERED
            | EventType::TASK_BULK
            | EventType::TASK_RESTORED
            | EventType::PROJECT_CREATED
            | EventType::PROJECT_UPDATED
            | EventType::PROJECT_DELETED
            | EventType::SECTION_CREATED
            | EventType::SECTION_UPDATED
            | EventType::SECTION_DELETED
            | EventType::TAG_CREATED
            | EventType::TAG_UPDATED
            | EventType::TAG_DELETED
            | EventType::TEMPLATE_CREATED
            | EventType::TEMPLATE_UPDATED
            | EventType::TEMPLATE_DELETED
            | EventType::TEMPLATE_APPLIED
            | EventType::SAVED_FILTER_CREATED
            | EventType::SAVED_FILTER_UPDATED
            | EventType::SAVED_FILTER_DELETED
            | EventType::COMMENT_CREATED
            | EventType::COMMENT_UPDATED
            | EventType::COMMENT_DELETED
            | EventType::RELATION_ADDED
            | EventType::RELATION_REMOVED
            | EventType::OPERATION_UNDONE
            | EventType::TIME_BLOCK_CREATED
            | EventType::TIME_BLOCK_UPDATED
            | EventType::TIME_BLOCK_DELETED
            | EventType::TIME_BLOCK_REPLANNED
            | EventType::TIME_SLOT_CREATED
            | EventType::TIME_SLOT_UPDATED
            | EventType::TIME_SLOT_DELETED
            | EventType::TIME_SLOT_MEMBERSHIP_UPDATED
            | EventType::SETTINGS_UPDATED
            | EventType::IMPORT_APPLIED
            | EventType::AI_SESSION_CHANGED
            | EventType::AI_SESSION_DELETED
            | EventType::AI_MEMORY_CHANGED
            | EventType::AI_MEMORY_DELETED
            | EventType::AI_APPROVAL_CHANGED
            | EventType::PLUGIN_INSTALLED
            | EventType::PLUGIN_REPLACED
            | EventType::PLUGIN_UNINSTALLED
            | EventType::PLUGIN_ENABLED
            | EventType::PLUGIN_DISABLED
            | EventType::PLUGIN_RETRY_REQUESTED
            | EventType::PLUGIN_PUBLISHER_TRUSTED
            | EventType::PLUGIN_PUBLISHER_REVOKED
            | EventType::PLUGIN_COMMUNITY_POLICY_UPDATED
            | EventType::PLUGIN_GRANTS_REPLACED
            | EventType::PLUGIN_GRANTS_REVOKED
            | EventType::PLUGIN_SETTING_UPDATED
            | EventType::PLUGIN_SETTING_DELETED
            | EventType::PLUGIN_HEALTH_CHANGED
    ) {
        Ok(())
    } else {
        Err(RepositoryError::Storage("unknown event type".to_owned()))
    }
}

pub(crate) fn validate_committed_event(event: &CommittedEvent) -> Result<(), RepositoryError> {
    if event.revision == 0 {
        return Err(RepositoryError::Storage(
            "event revision is zero".to_owned(),
        ));
    }
    validate_event_type(event.event_type.as_str())?;
    if let Some(primary) = &event.primary {
        validate_resource_id(primary.resource_type, &primary.id)?;
    }
    validate_task_ids(&event.affected.task_ids)?;
    if event.affected.plugin_ids.len() > junban_app::PLUGINS_INSTALLED_MAX
        || event
            .affected
            .plugin_ids
            .windows(2)
            .any(|pair| pair[0] >= pair[1])
    {
        return Err(RepositoryError::Storage(
            "event affected plugin IDs exceed the bounded contract".to_owned(),
        ));
    }
    let oversized_tags = event.affected.tag_ids.len() > junban_domain::MAX_BULK_IDS
        && !event.has_legacy_import_tag_history_shape();
    if oversized_tags
        || [
            event.affected.project_ids.len(),
            event.affected.section_ids.len(),
            event.affected.template_ids.len(),
            event.affected.saved_filter_ids.len(),
            event.affected.comment_ids.len(),
            event.affected.time_block_ids.len(),
            event.affected.time_slot_ids.len(),
        ]
        .into_iter()
        .any(|count| count > junban_domain::MAX_BULK_IDS)
    {
        return Err(RepositoryError::Storage(
            "event affected IDs exceed the bounded contract".to_owned(),
        ));
    }
    if let Some(snapshot) = &event.snapshot {
        match snapshot {
            ResourceSnapshot::Task { task } => validate_task_value(task)?,
            ResourceSnapshot::Project { project } => {
                EntityName::new(project.name.as_str()).map_err(storage_error)?;
                HexColor::new(project.color.as_str()).map_err(storage_error)?;
            }
            ResourceSnapshot::Section { section } => {
                EntityName::new(section.name.as_str()).map_err(storage_error)?;
            }
            ResourceSnapshot::Tag { tag } => {
                TagName::new(tag.name.as_str()).map_err(storage_error)?;
                HexColor::new(tag.color.as_str()).map_err(storage_error)?;
            }
            ResourceSnapshot::Template { template } => {
                EntityName::new(template.name.as_str()).map_err(storage_error)?;
                TaskTitle::new(template.title.as_str()).map_err(storage_error)?;
            }
            ResourceSnapshot::SavedFilter { saved_filter } => {
                EntityName::new(saved_filter.name.as_str()).map_err(storage_error)?;
                junban_domain::FilterQuery::new(saved_filter.query.as_str())
                    .map_err(storage_error)?;
            }
            ResourceSnapshot::Comment { comment } => {
                CommentBody::new(comment.content.as_str()).map_err(storage_error)?;
            }
            ResourceSnapshot::TimeBlock { time_block } => validate_time_block_value(time_block)?,
            ResourceSnapshot::TimeSlot { time_slot } => validate_time_slot_value(time_slot)?,
            ResourceSnapshot::Plugin { plugin } => {
                junban_plugin_sdk::PluginId::parse(plugin.plugin_id.to_string())
                    .map_err(storage_error)?;
                if event.primary.as_ref().is_none_or(|primary| {
                    primary.resource_type != ResourceType::Plugin
                        || primary.id != plugin.plugin_id.as_str()
                }) {
                    return Err(RepositoryError::Storage(
                        "plugin event snapshot identity mismatch".to_owned(),
                    ));
                }
                junban_plugin_sdk::compare_versions(&plugin.version, &plugin.version)
                    .map_err(storage_error)?;
                let capabilities_canonical = plugin.requested_capabilities.len()
                    <= junban_plugin_sdk::PERMISSIONS_MAX
                    && plugin
                        .requested_capabilities
                        .windows(2)
                        .all(|pair| pair[0] < pair[1]);
                let granted_capabilities_canonical = plugin.granted_capabilities.len()
                    <= junban_plugin_sdk::PERMISSIONS_MAX
                    && plugin
                        .granted_capabilities
                        .windows(2)
                        .all(|pair| pair[0] < pair[1])
                    && plugin
                        .granted_capabilities
                        .iter()
                        .all(|capability| plugin.requested_capabilities.contains(capability));
                let dependencies_canonical = plugin.dependencies.len()
                    <= junban_plugin_sdk::PLUGIN_DEPENDENCIES_MAX
                    && plugin.dependencies.windows(2).all(|pair| pair[0] < pair[1])
                    && !plugin.dependencies.contains(&plugin.plugin_id);
                let runtime_state_consistent = plugin_validation::valid_runtime_health_summary(
                    plugin.runtime_state,
                    plugin.desired_enabled,
                    plugin.last_error_code.as_deref(),
                );
                if plugin.name.is_empty()
                    || plugin.name.len() > 128
                    || plugin.name != plugin.name.trim()
                    || plugin.name.chars().any(|character| {
                        character.is_control()
                            || matches!(
                                character,
                                '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
                            )
                    })
                    || plugin.version.is_empty()
                    || plugin.version.len() > 64
                    || plugin.package_generation == 0
                    || plugin.package_generation > i64::MAX as u64
                    || plugin.activation_epoch > i64::MAX as u64
                    || !capabilities_canonical
                    || !granted_capabilities_canonical
                    || !dependencies_canonical
                    || !runtime_state_consistent
                    || (plugin.runtime_state == junban_app::PluginRuntimeState::Active
                        && !plugin.dependencies_satisfied)
                {
                    return Err(RepositoryError::Storage(
                        "invalid plugin event snapshot".to_owned(),
                    ));
                }
            }
        }
    }
    Ok(())
}

fn validate_resource_id(kind: ResourceType, id: &str) -> Result<(), RepositoryError> {
    match kind {
        ResourceType::Task => TaskId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::Project => ProjectId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::Section => SectionId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::Tag => TagId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::Template => TemplateId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::SavedFilter => SavedFilterId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::Comment => CommentId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::Operation => OperationId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::TimeBlock => TimeBlockId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::TimeSlot => TimeSlotId::parse(id).map(|_| ()).map_err(storage_error),
        ResourceType::Settings if id == "settings" => Ok(()),
        ResourceType::AiSession => parse_canonical_ai_id(id, AiSessionId::parse).map(|_| ()),
        ResourceType::AiMemory => parse_canonical_ai_id(id, AiMemoryId::parse).map(|_| ()),
        ResourceType::AiApproval => parse_canonical_ai_id(id, AiApprovalId::parse).map(|_| ()),
        ResourceType::Plugin => junban_plugin_sdk::PluginId::parse(id)
            .map(|_| ())
            .map_err(storage_error),
        ResourceType::Relation => Ok(()),
        _ => Err(RepositoryError::Storage(
            "invalid event resource id".to_owned(),
        )),
    }
}

pub(crate) fn validate_task_value(task: &Task) -> Result<(), RepositoryError> {
    TaskTitle::new(task.title.as_str()).map_err(storage_error)?;
    MarkdownText::new(task.description.as_str()).map_err(storage_error)?;
    validate_task_tags(&task.tag_ids).map_err(storage_error)?;
    if let Some(priority) = task.priority {
        Priority::new(priority.get()).map_err(storage_error)?;
    }
    if let Some(dread) = task.dread {
        DreadLevel::new(dread.get()).map_err(storage_error)?;
    }
    if let Some(minutes) = task.estimated_minutes {
        EstimatedMinutes::new(minutes.get()).map_err(storage_error)?;
    }
    if let Some(minutes) = task.actual_minutes {
        ActualMinutes::new(minutes.get()).map_err(storage_error)?;
    }
    if let Some(day) = task.recurrence_anchor_day {
        MonthlyAnchorDay::new(day.get()).map_err(storage_error)?;
        if task.recurrence_rule.is_none() {
            return Err(RepositoryError::Storage(
                "task recurrence anchor has no rule".to_owned(),
            ));
        }
    }
    if let Some(rule) = &task.recurrence_rule {
        RecurrenceRule::new(rule.as_str()).map_err(storage_error)?;
    }
    if let Some(due_time) = &task.due_time {
        TimeZoneName::new(due_time.time_zone.as_str()).map_err(storage_error)?;
        if task.due_date.is_none() {
            return Err(RepositoryError::Storage(
                "task due time has no date".to_owned(),
            ));
        }
    }
    if task.section_id.is_some() && task.project_id.is_none()
        || task.parent_id == Some(task.id)
        || task.recurrence_source_id == Some(task.id)
        || task.revision == 0
    {
        return Err(RepositoryError::Storage(
            "invalid task relationship".to_owned(),
        ));
    }
    match task.status {
        TaskStatus::Completed if task.completed_at.is_some() && task.cancelled_at.is_none() => {}
        TaskStatus::Cancelled if task.completed_at.is_none() && task.cancelled_at.is_some() => {}
        TaskStatus::Pending if task.completed_at.is_none() && task.cancelled_at.is_none() => {}
        _ => {
            return Err(RepositoryError::Storage(
                "invalid task status timestamps".to_owned(),
            ));
        }
    }
    Ok(())
}

pub(crate) fn validate_time_block_value(block: &TimeBlock) -> Result<(), RepositoryError> {
    EntityName::new(block.title.as_str()).map_err(storage_error)?;
    block.range.validate().map_err(storage_error)?;
    TimeZoneName::new(block.range.time_zone.as_str()).map_err(storage_error)?;
    if let Some(color) = &block.color {
        HexColor::new(color.as_str()).map_err(storage_error)?;
    }
    if let Some(rule) = &block.recurrence_rule {
        RecurrenceRule::new(rule.as_str()).map_err(storage_error)?;
    }
    if block.recurrence_parent_id == Some(block.id) || block.revision == 0 {
        return Err(RepositoryError::Storage("invalid time block".to_owned()));
    }
    Ok(())
}

pub(crate) fn validate_time_slot_value(slot: &TimeSlot) -> Result<(), RepositoryError> {
    EntityName::new(slot.title.as_str()).map_err(storage_error)?;
    slot.range.validate().map_err(storage_error)?;
    TimeZoneName::new(slot.range.time_zone.as_str()).map_err(storage_error)?;
    if let Some(color) = &slot.color {
        HexColor::new(color.as_str()).map_err(storage_error)?;
    }
    if let Some(rule) = &slot.recurrence_rule {
        RecurrenceRule::new(rule.as_str()).map_err(storage_error)?;
    }
    junban_domain::OrderedSlotMembership::new(slot.task_ids.as_slice().to_vec())
        .map_err(storage_error)?;
    if slot.recurrence_parent_id == Some(slot.id) || slot.revision == 0 {
        return Err(RepositoryError::Storage("invalid time slot".to_owned()));
    }
    Ok(())
}

pub(crate) fn validate_task_ids(ids: &[TaskId]) -> Result<(), RepositoryError> {
    if ids.len() > junban_domain::MAX_BULK_IDS {
        return Err(RepositoryError::Storage(
            "too many task IDs in serialized material".to_owned(),
        ));
    }
    let mut seen = std::collections::HashSet::with_capacity(ids.len());
    if ids.iter().all(|id| seen.insert(*id)) {
        Ok(())
    } else {
        Err(RepositoryError::Storage(
            "duplicate task IDs in serialized material".to_owned(),
        ))
    }
}

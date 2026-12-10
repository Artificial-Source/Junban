//! Provider-visible tool catalog: registration order, descriptions and JSON schemas.
//!
//! Argument validation and decoding live in the parent module; this file only describes
//! what is advertised to models.

use std::sync::LazyLock;

use junban_ai::ToolSpec;
use junban_domain::{
    AI_CONTEXT_MEMORIES_MAX, AI_MEMORY_BYTES_MAX, MAX_BULK_IDS, MAX_ENTITY_NAME_CHARS,
    MAX_MARKDOWN_CHARS, MAX_QUERY_PAGE_LIMIT, MAX_RECURRENCE_RULE_CHARS, MAX_TAG_NAME_CHARS,
    MAX_TAGS_PER_TASK, MAX_TASK_TITLE_CHARS, MAX_TIMEZONE_NAME_CHARS,
};
use serde_json::{Value, json};

use super::{
    AI_TOOL_AUTO_SCHEDULE_BLOCKS_MAX, AI_TOOL_COMPOSITE_CREATE_MAX, AI_TOOL_COUNT, ToolEffect,
    ToolRegistration,
};

const ONE_CALL_PER_ROUND: &str =
    " Exactly one tool call is accepted per round; do not emit multiple calls.";

pub(super) static TOOL_REGISTRATIONS: [ToolRegistration; AI_TOOL_COUNT] = [
    ToolRegistration {
        name: "create_task",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "update_task",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "complete_task",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "delete_task",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "query_tasks",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "break_down_task",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "extract_tasks_from_text",
        default_effect: ToolEffect::Read,
        dynamic_effect: true,
    },
    ToolRegistration {
        name: "bulk_create_tasks",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "bulk_complete_tasks",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "bulk_update_tasks",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "find_similar_tasks",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "check_duplicates",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "create_project",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "list_projects",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "get_project",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "update_project",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "delete_project",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "list_tags",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "add_tags_to_task",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "remove_tags_from_task",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "list_reminders",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "set_reminder",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "snooze_reminder",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "dismiss_reminder",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "analyze_completion_patterns",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "check_overcommitment",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "analyze_workload",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "get_energy_recommendations",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "get_productivity_stats",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "estimate_task_duration",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "time_tracking_summary",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "suggest_tags",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "plan_my_day",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "daily_review",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "weekly_review",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "save_memory",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "recall_memories",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "forget_memory",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "auto_schedule_day",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "apply_auto_schedule_day",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "reschedule_day",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "timeblocking_list_blocks",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "timeblocking_create_block",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "timeblocking_update_block",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "timeblocking_delete_block",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "timeblocking_schedule_task",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "timeblocking_get_availability",
        default_effect: ToolEffect::Read,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "timeblocking_set_recurrence",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
    ToolRegistration {
        name: "timeblocking_replan_day",
        default_effect: ToolEffect::ApprovalRequired,
        dynamic_effect: false,
    },
];

pub(super) static TOOL_SPECS: LazyLock<Vec<ToolSpec>> = LazyLock::new(build_tool_specs);

fn build_tool_specs() -> Vec<ToolSpec> {
    TOOL_REGISTRATIONS
        .iter()
        .map(|entry| ToolSpec {
            name: entry.name.to_owned(),
            description: tool_description(entry.name),
            parameters: tool_parameters(entry.name),
        })
        .collect()
}

fn tool_description(name: &str) -> String {
    let base = match name {
        "create_task" => "Create one task with validated fields.",
        "update_task" => "Update fields on one existing task.",
        "complete_task" => "Mark one task completed.",
        "delete_task" => "Delete one task.",
        "query_tasks" => "Query tasks with an optional filter string and bounds.",
        "break_down_task" => "Create bounded child subtasks under one parent task.",
        "extract_tasks_from_text" => {
            "Deterministically extract task titles from text. dry_run defaults true (preview only)."
        }
        "bulk_create_tasks" => "Create multiple tasks from titles in one approved action.",
        "bulk_complete_tasks" => "Complete multiple tasks in one approved bulk action.",
        "bulk_update_tasks" => {
            "Apply exactly one bounded bulk field-update group to multiple tasks. Groups: tag changes (add_tag_ids and/or remove_tag_ids), project_id, priority alone, or schedule fields (due_date/due_time/someday). Groups cannot be combined."
        }
        "find_similar_tasks" => "Find tasks with similar titles using local comparison.",
        "check_duplicates" => "Check for duplicate or near-duplicate task titles.",
        "create_project" => "Create one project.",
        "list_projects" => "List projects from the catalog snapshot.",
        "get_project" => "Get one project by exact ID lookup.",
        "update_project" => "Update one project.",
        "delete_project" => "Delete one project.",
        "list_tags" => "List tags from the catalog snapshot.",
        "add_tags_to_task" => "Add existing tags to one task. Does not create tags.",
        "remove_tags_from_task" => "Remove tags from one task.",
        "list_reminders" => "List reminder schedules for one task or a bounded task set.",
        "set_reminder" => "Set or replace one task reminder instant.",
        "snooze_reminder" => "Snooze one task reminder to a new instant.",
        "dismiss_reminder" => "Dismiss one task reminder.",
        "analyze_completion_patterns" => {
            "Local analysis of completion patterns over a bounded date range."
        }
        "check_overcommitment" => "Compare planned estimate load against daily capacity.",
        "analyze_workload" => "Local workload summary for pending work.",
        "get_energy_recommendations" => {
            "Local energy-oriented task recommendations (frog/jar/menu)."
        }
        "get_productivity_stats" => "Local productivity stats for a bounded date range.",
        "estimate_task_duration" => "Estimate duration from similar local completed tasks.",
        "time_tracking_summary" => "Summarize tracked actual minutes over a date range.",
        "suggest_tags" => "Suggest existing catalog tags for a title/description.",
        "plan_my_day" => "Return the Plan My Day summary for a civil date.",
        "daily_review" => "Return the end-of-day review for a civil date.",
        "weekly_review" => "Return the weekly review for a civil date.",
        "save_memory" => "Save one explicit content-only memory.",
        "recall_memories" => "Recall up to 50 explicit memories for context.",
        "forget_memory" => "Delete one explicit memory.",
        "auto_schedule_day" => "Preview a deterministic day schedule only. Does not apply changes.",
        "apply_auto_schedule_day" => {
            "Apply exact approved auto-schedule blocks by creating one time block per entry. Does not recompute the schedule."
        }
        "reschedule_day" => "Preview a deterministic reschedule plan only. Does not apply changes.",
        "timeblocking_list_blocks" => "List time blocks and slots in a civil date range.",
        "timeblocking_create_block" => "Create one time block.",
        "timeblocking_update_block" => "Update one time block.",
        "timeblocking_delete_block" => "Delete one time block.",
        "timeblocking_schedule_task" => "Schedule one task into a new time block.",
        "timeblocking_get_availability" => "Compute free civil intervals for one date.",
        "timeblocking_set_recurrence" => "Set recurrence metadata on one time block.",
        "timeblocking_replan_day" => {
            "Apply automatic replan of unlocked past blocks using server-owned candidates."
        }
        _ => "Junban tool.",
    };
    format!("{base}{ONE_CALL_PER_ROUND}")
}

fn tool_parameters(name: &str) -> Value {
    match name {
        "create_task" => object(
            json!({
                "title": string_prop("Task title", MAX_TASK_TITLE_CHARS),
                "description": string_prop("Optional description", MAX_MARKDOWN_CHARS),
                "priority": int_prop("Priority 1..=4", 1, 4),
                "due_date": string_prop("Due date YYYY-MM-DD", 10),
                "due_time": string_prop("Due time HH:MM[:SS]", 16),
                "estimated_minutes": int_prop("Positive estimate minutes", 1, 100_000),
                "dread": int_prop("Dread 1..=5", 1, 5),
                "project_id": uuid_prop("Project ID"),
                "parent_id": uuid_prop("Parent task ID"),
                "tag_ids": uuid_array_prop("Existing tag IDs", MAX_TAGS_PER_TASK),
                "someday": bool_prop("Someday flag"),
                "recurrence_rule": string_prop("Recurrence rule", MAX_RECURRENCE_RULE_CHARS),
            }),
            &["title"],
        ),
        "update_task" => object(
            json!({
                "task_id": uuid_prop("Task ID"),
                "title": string_prop("New title", MAX_TASK_TITLE_CHARS),
                "description": string_prop("New description", MAX_MARKDOWN_CHARS),
                "priority": nullable_int_prop("Priority 1..=4 or null to clear", 1, 4),
                "due_date": nullable_string_prop("Due date or null to clear", 10),
                "due_time": nullable_string_prop("Due time or null to clear", 16),
                "estimated_minutes": nullable_int_prop("Estimate or null to clear", 1, 100_000),
                "dread": nullable_int_prop("Dread or null to clear", 1, 5),
                "project_id": nullable_uuid_prop("Project ID or null to clear"),
                "parent_id": nullable_uuid_prop("Parent task ID or null to clear"),
                "tag_ids": uuid_array_prop("Replacement tag IDs", MAX_TAGS_PER_TASK),
                "someday": bool_prop("Someday flag"),
                "recurrence_rule": nullable_string_prop("Recurrence or null to clear", MAX_RECURRENCE_RULE_CHARS),
                "clear_reminder": bool_prop("When true, clears remind_at"),
            }),
            &["task_id"],
        ),
        "complete_task" | "delete_task" => {
            object(json!({ "task_id": uuid_prop("Task ID") }), &["task_id"])
        }
        "query_tasks" => object(
            json!({
                "query": string_prop("Optional filter string", 10_000),
                "project_id": uuid_prop("Optional project filter"),
                "status": string_enum_prop("Status filter", &["pending", "completed", "cancelled"]),
                "limit": int_prop("Page limit", 1, i64::from(MAX_QUERY_PAGE_LIMIT)),
            }),
            &[],
        ),
        "break_down_task" => object(
            json!({
                "task_id": uuid_prop("Parent task ID"),
                "subtasks": {
                    "type": "array",
                    "description": "Child task titles",
                    "minItems": 1,
                    "maxItems": AI_TOOL_COMPOSITE_CREATE_MAX,
                    "items": string_prop("Subtask title", MAX_TASK_TITLE_CHARS),
                }
            }),
            &["task_id", "subtasks"],
        ),
        "extract_tasks_from_text" => object(
            json!({
                "text": string_prop("Source text", MAX_MARKDOWN_CHARS),
                "dry_run": bool_prop("When true (default), preview only"),
                "project_id": uuid_prop("Optional project for apply"),
            }),
            &["text"],
        ),
        "bulk_create_tasks" => object(
            json!({
                "titles": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": AI_TOOL_COMPOSITE_CREATE_MAX,
                    "items": string_prop("Task title", MAX_TASK_TITLE_CHARS),
                },
                "project_id": uuid_prop("Optional shared project"),
                "due_date": string_prop("Optional shared due date", 10),
            }),
            &["titles"],
        ),
        "bulk_complete_tasks" => object(
            json!({
                "task_ids": uuid_array_prop("Task IDs", MAX_BULK_IDS),
            }),
            &["task_ids"],
        ),
        "bulk_update_tasks" => object(
            json!({
                "task_ids": uuid_array_prop_min(
                    "Task IDs (1..=500 unique)",
                    1,
                    MAX_BULK_IDS
                ),
                "priority": nullable_int_prop(
                    "Priority-only group: set priority or null. Mutually exclusive with tags, project_id, and schedule fields",
                    1,
                    4
                ),
                "due_date": nullable_string_prop(
                    "Schedule group field: due date or null. Combine only with due_time/someday",
                    10
                ),
                "due_time": nullable_string_prop(
                    "Schedule group field: due time or null. Combine only with due_date/someday",
                    16
                ),
                "someday": bool_prop(
                    "Schedule group field: someday flag. Combine only with due_date/due_time"
                ),
                "project_id": nullable_uuid_prop(
                    "Project-move group: project id or null. Mutually exclusive with other groups"
                ),
                "add_tag_ids": uuid_array_prop(
                    "Tag group: tag IDs to add. May combine with remove_tag_ids only",
                    MAX_TAGS_PER_TASK
                ),
                "remove_tag_ids": uuid_array_prop(
                    "Tag group: tag IDs to remove. May combine with add_tag_ids only",
                    MAX_TAGS_PER_TASK
                ),
            }),
            &["task_ids"],
        ),
        "find_similar_tasks" => object(
            json!({
                "title": string_prop("Reference title", MAX_TASK_TITLE_CHARS),
                "limit": int_prop("Max matches", 1, i64::from(MAX_QUERY_PAGE_LIMIT)),
            }),
            &["title"],
        ),
        "check_duplicates" => object(
            json!({ "title": string_prop("Title to check", MAX_TASK_TITLE_CHARS) }),
            &["title"],
        ),
        "create_project" => object(
            json!({
                "name": string_prop("Project name", MAX_ENTITY_NAME_CHARS),
                "color": string_prop("Optional #RRGGBB color", 7),
                "favorite": bool_prop("Favorite flag"),
            }),
            &["name"],
        ),
        "list_projects" | "list_tags" => empty_object(),
        "get_project" | "delete_project" => object(
            json!({ "project_id": uuid_prop("Project ID") }),
            &["project_id"],
        ),
        "update_project" => object(
            json!({
                "project_id": uuid_prop("Project ID"),
                "name": string_prop("New name", MAX_ENTITY_NAME_CHARS),
                "color": string_prop("New color", 7),
                "favorite": bool_prop("Favorite flag"),
                "archived": bool_prop("Archived flag"),
            }),
            &["project_id"],
        ),
        "add_tags_to_task" | "remove_tags_from_task" => object(
            json!({
                "task_id": uuid_prop("Task ID"),
                "tag_ids": uuid_array_prop("Existing tag IDs", MAX_TAGS_PER_TASK),
                "tag_names": {
                    "type": "array",
                    "maxItems": MAX_TAGS_PER_TASK,
                    "items": string_prop("Existing tag name", MAX_TAG_NAME_CHARS),
                }
            }),
            &["task_id"],
        ),
        "list_reminders" => object(
            json!({
                "task_id": uuid_prop("Optional task filter"),
                "limit": int_prop("Max reminders", 1, i64::from(MAX_QUERY_PAGE_LIMIT)),
            }),
            &[],
        ),
        "set_reminder" | "snooze_reminder" => object(
            json!({
                "task_id": uuid_prop("Task ID"),
                "remind_at": string_prop("RFC 3339 instant", 40),
            }),
            &["task_id", "remind_at"],
        ),
        "dismiss_reminder" => object(json!({ "task_id": uuid_prop("Task ID") }), &["task_id"]),
        "analyze_completion_patterns" | "get_productivity_stats" | "time_tracking_summary" => {
            object(
                json!({
                    "from": string_prop("Range start YYYY-MM-DD", 10),
                    "to": string_prop("Range end YYYY-MM-DD", 10),
                }),
                &[],
            )
        }
        "check_overcommitment"
        | "analyze_workload"
        | "get_energy_recommendations"
        | "plan_my_day"
        | "daily_review"
        | "weekly_review"
        | "auto_schedule_day"
        | "reschedule_day"
        | "timeblocking_get_availability" => object(
            json!({ "date": string_prop("Civil date YYYY-MM-DD", 10) }),
            &[],
        ),
        "estimate_task_duration" => object(
            json!({
                "task_id": uuid_prop("Optional existing task"),
                "title": string_prop("Optional title", MAX_TASK_TITLE_CHARS),
            }),
            &[],
        ),
        "suggest_tags" => object(
            json!({
                "title": string_prop("Task title", MAX_TASK_TITLE_CHARS),
                "description": string_prop("Optional description", MAX_MARKDOWN_CHARS),
                "limit": int_prop("Max suggestions", 1, 20),
            }),
            &["title"],
        ),
        "save_memory" => object(
            json!({ "content": string_prop("Memory content only", AI_MEMORY_BYTES_MAX) }),
            &["content"],
        ),
        "recall_memories" => object(
            json!({
                "session_id": uuid_prop("Optional session for linked-first selection"),
                "limit": int_prop(
                    "Max memories",
                    1,
                    i64::from(AI_CONTEXT_MEMORIES_MAX),
                ),
            }),
            &[],
        ),
        "forget_memory" => object(
            json!({ "memory_id": uuid_prop("Memory ID") }),
            &["memory_id"],
        ),
        "apply_auto_schedule_day" => object(
            json!({
                "date": string_prop("Civil date YYYY-MM-DD", 10),
                "blocks": {
                    "type": "array",
                    "description": "Exact approved blocks to create",
                    "minItems": 1,
                    "maxItems": AI_TOOL_AUTO_SCHEDULE_BLOCKS_MAX,
                    "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "properties": {
                            "task_id": uuid_prop("Task ID"),
                            "title": string_prop("Block title", MAX_ENTITY_NAME_CHARS),
                            "date": string_prop("Civil date YYYY-MM-DD", 10),
                            "start": string_prop("Start time", 16),
                            "end": string_prop("End time", 16),
                            "time_zone": string_prop("IANA time zone", MAX_TIMEZONE_NAME_CHARS),
                            "estimated_minutes": int_prop("Duration minutes", 15, 240),
                        },
                        "required": [
                            "task_id",
                            "title",
                            "date",
                            "start",
                            "end",
                            "time_zone",
                            "estimated_minutes"
                        ],
                    }
                }
            }),
            &["date", "blocks"],
        ),
        "timeblocking_list_blocks" => object(
            json!({
                "from": string_prop("Range start YYYY-MM-DD", 10),
                "to": string_prop("Range end YYYY-MM-DD", 10),
            }),
            &[],
        ),
        "timeblocking_create_block" => object(
            json!({
                "title": string_prop("Block title", MAX_ENTITY_NAME_CHARS),
                "date": string_prop("Civil date", 10),
                "start": string_prop("Start time", 16),
                "end": string_prop("End time", 16),
                "time_zone": string_prop("IANA time zone", MAX_TIMEZONE_NAME_CHARS),
                "task_id": uuid_prop("Optional linked task"),
                "color": string_prop("Optional color", 7),
                "locked": bool_prop("Locked flag"),
                "recurrence_rule": string_prop("Optional recurrence", MAX_RECURRENCE_RULE_CHARS),
            }),
            &["title", "date", "start", "end"],
        ),
        "timeblocking_update_block" => object(
            json!({
                "block_id": uuid_prop("Block ID"),
                "title": string_prop("New title", MAX_ENTITY_NAME_CHARS),
                "date": string_prop("New date", 10),
                "start": string_prop("New start", 16),
                "end": string_prop("New end", 16),
                "time_zone": string_prop("IANA time zone", MAX_TIMEZONE_NAME_CHARS),
                "color": nullable_string_prop("Color or null", 7),
                "locked": bool_prop("Locked flag"),
                "task_id": nullable_uuid_prop("Task or null"),
            }),
            &["block_id"],
        ),
        "timeblocking_delete_block" => {
            object(json!({ "block_id": uuid_prop("Block ID") }), &["block_id"])
        }
        "timeblocking_schedule_task" => object(
            json!({
                "task_id": uuid_prop("Task ID"),
                "date": string_prop("Civil date", 10),
                "start": string_prop("Start time", 16),
                "end": string_prop("End time", 16),
                "time_zone": string_prop("IANA time zone", MAX_TIMEZONE_NAME_CHARS),
                "title": string_prop("Optional block title", MAX_ENTITY_NAME_CHARS),
            }),
            &["task_id", "date", "start", "end"],
        ),
        "timeblocking_set_recurrence" => object(
            json!({
                "block_id": uuid_prop("Block ID"),
                "recurrence_rule": string_prop("Recurrence rule", MAX_RECURRENCE_RULE_CHARS),
            }),
            &["block_id", "recurrence_rule"],
        ),
        "timeblocking_replan_day" => object(
            json!({
                "action": string_enum_prop(
                    "Replan action",
                    &["move_to_today", "move_to_tomorrow", "delete"],
                ),
            }),
            &["action"],
        ),
        _ => empty_object(),
    }
}

fn empty_object() -> Value {
    object(json!({}), &[])
}

fn object(properties: Value, required: &[&str]) -> Value {
    let mut schema = json!({
        "type": "object",
        "additionalProperties": false,
        "properties": properties,
    });
    if !required.is_empty() {
        schema["required"] = Value::Array(
            required
                .iter()
                .map(|name| Value::String((*name).to_owned()))
                .collect(),
        );
    }
    schema
}

fn string_prop(description: &str, max_length: usize) -> Value {
    json!({
        "type": "string",
        "description": description,
        "minLength": 1,
        "maxLength": max_length,
    })
}

fn nullable_string_prop(description: &str, max_length: usize) -> Value {
    json!({
        "description": description,
        "anyOf": [
            { "type": "string", "minLength": 1, "maxLength": max_length },
            { "type": "null" }
        ]
    })
}

fn uuid_prop(description: &str) -> Value {
    json!({
        "type": "string",
        "description": description,
        "minLength": 36,
        "maxLength": 36,
    })
}

fn nullable_uuid_prop(description: &str) -> Value {
    json!({
        "description": description,
        "anyOf": [
            { "type": "string", "minLength": 36, "maxLength": 36 },
            { "type": "null" }
        ]
    })
}

fn bool_prop(description: &str) -> Value {
    json!({ "type": "boolean", "description": description })
}

fn int_prop(description: &str, min: i64, max: i64) -> Value {
    json!({
        "type": "integer",
        "description": description,
        "minimum": min,
        "maximum": max,
    })
}

fn nullable_int_prop(description: &str, min: i64, max: i64) -> Value {
    json!({
        "description": description,
        "anyOf": [
            { "type": "integer", "minimum": min, "maximum": max },
            { "type": "null" }
        ]
    })
}

fn uuid_array_prop(description: &str, max_items: usize) -> Value {
    uuid_array_prop_min(description, 0, max_items)
}

fn uuid_array_prop_min(description: &str, min_items: usize, max_items: usize) -> Value {
    let mut schema = json!({
        "type": "array",
        "description": description,
        "maxItems": max_items,
        "items": {
            "type": "string",
            "minLength": 36,
            "maxLength": 36,
        }
    });
    if min_items > 0 {
        schema["minItems"] = json!(min_items);
    }
    schema
}

fn string_enum_prop(description: &str, values: &[&str]) -> Value {
    json!({
        "type": "string",
        "description": description,
        "enum": values,
    })
}

//! Process tests for concise human CLI rendering (P5-DOG-001).

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

use junban_server::TOKEN_FILE;
use serde_json::Value;

fn unique_temp(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "junban-cli-human-{label}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

fn write_token(profile: &Path) {
    fs::create_dir_all(profile).unwrap();
    fs::write(profile.join(TOKEN_FILE), format!("{}\n", "77".repeat(32))).unwrap();
}

fn junban() -> Command {
    Command::new(env!("CARGO_BIN_EXE_junban"))
}

fn run_json(profile: &Path, args: &[&str]) -> (i32, Value, String) {
    let output = junban()
        .args(["--json", "--data-dir", profile.to_str().unwrap()])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .expect("spawn junban");
    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8(output.stderr).unwrap();
    let code = output.status.code().unwrap_or(1);
    let trimmed = stdout.trim_end_matches('\n');
    assert!(
        !trimmed.contains('\n'),
        "stdout must be one JSON value, got {stdout:?}; stderr={stderr}"
    );
    let value: Value = serde_json::from_str(trimmed).unwrap_or_else(|error| {
        panic!("stdout JSON decode failed: {error}; stdout={stdout:?}; stderr={stderr}")
    });
    (code, value, stderr)
}

fn run_human(profile: &Path, args: &[&str]) -> (i32, String, String) {
    let output = junban()
        .args(["--data-dir", profile.to_str().unwrap()])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .expect("spawn junban");
    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8(output.stderr).unwrap();
    let code = output.status.code().unwrap_or(1);
    assert!(
        !stdout.contains("Bearer "),
        "human stdout leaked bearer: {stdout}"
    );
    assert!(
        !stdout.contains(&"77".repeat(32)),
        "human stdout leaked token: {stdout}"
    );
    (code, stdout, stderr)
}

fn assert_bounded_human(stdout: &str) {
    let trimmed = stdout.trim_end_matches('\n');
    assert!(!trimmed.is_empty(), "expected human stdout");
    assert!(
        !trimmed.trim_start().starts_with('{'),
        "human output must not start with JSON object: {stdout:?}"
    );
    assert!(
        !trimmed.contains("\"snapshot\""),
        "human output must not dump snapshot JSON: {stdout:?}"
    );
    assert!(
        trimmed.len() < 4_096,
        "human output unexpectedly large ({} bytes): {stdout:?}",
        trimmed.len()
    );
}

fn mutation_ids(value: &Value) -> (String, String, String) {
    let event = value
        .get("event")
        .unwrap_or_else(|| panic!("missing event: {value}"));
    let operation = event["operation_id"]
        .as_str()
        .expect("operation_id")
        .to_owned();
    let resource_id = event
        .pointer("/primary/id")
        .and_then(Value::as_str)
        .or_else(|| event.pointer("/snapshot/task/id").and_then(Value::as_str))
        .or_else(|| {
            event
                .pointer("/snapshot/project/id")
                .and_then(Value::as_str)
        })
        .or_else(|| event.pointer("/snapshot/tag/id").and_then(Value::as_str))
        .expect("resource id")
        .to_owned();
    let event_type = event["event_type"].as_str().expect("event_type").to_owned();
    (event_type, resource_id, operation)
}

#[test]
fn ergonomic_human_output_is_concise_and_json_unchanged() {
    let root = unique_temp("render");
    let profile = root.join("profile");
    write_token(&profile);

    let (code, project_json, _) = run_json(&profile, &["project", "add", "Automation Dogfood"]);
    assert_eq!(code, 0, "project add json failed: {project_json}");
    let (event_type, project_id, project_op) = mutation_ids(&project_json);
    assert!(project_json.pointer("/event/snapshot").is_some());

    let (code, project_human, stderr) = run_human(&profile, &["project", "add", "Human Project"]);
    assert_eq!(code, 0, "project add human failed: {stderr}");
    assert_bounded_human(&project_human);
    assert_eq!(project_human.lines().count(), 1);
    assert!(project_human.contains("project.created") || project_human.contains(&event_type));
    assert!(project_human.contains("revision="));
    assert!(project_human.contains("operation="));
    let human_project_op = project_human
        .split_whitespace()
        .find_map(|part| part.strip_prefix("operation="))
        .expect("operation id on human mutation line");
    assert!(uuid::Uuid::parse_str(human_project_op).is_ok());

    let (code, task_json, _) = run_json(
        &profile,
        &["task", "add", "Ship dogfood", "--due-date", "2030-01-15"],
    );
    assert_eq!(code, 0, "task add json failed: {task_json}");
    let (_, task_id, task_op) = mutation_ids(&task_json);
    assert_eq!(task_json["event"]["operation_id"], task_op);

    let (code, task_human, stderr) =
        run_human(&profile, &["task", "add", "Human task", "--priority", "2"]);
    assert_eq!(code, 0, "task add human failed: {stderr}");
    assert_bounded_human(&task_human);
    assert_eq!(task_human.lines().count(), 1);
    assert!(task_human.contains("task.created") || task_human.contains("task="));
    assert!(task_human.contains("operation="));
    let human_task_id = task_human
        .split_whitespace()
        .find_map(|part| part.strip_prefix("task="))
        .expect("task id on human mutation line");
    assert!(uuid::Uuid::parse_str(human_task_id).is_ok());

    let (code, list_human, stderr) = run_human(&profile, &["task", "list"]);
    assert_eq!(code, 0, "task list human failed: {stderr}");
    assert_bounded_human(&list_human);
    assert!(list_human.contains(&task_id) || list_human.contains(human_task_id));
    assert!(list_human.contains("Ship dogfood") || list_human.contains("Human task"));
    assert!(!list_human.contains("\"tasks\""));

    let (code, detail_human, stderr) = run_human(&profile, &["task", "get", &task_id]);
    assert_eq!(code, 0, "task get human failed: {stderr}");
    assert_bounded_human(&detail_human);
    assert!(detail_human.contains(&task_id));
    assert!(detail_human.contains("Ship dogfood"));
    assert!(detail_human.contains("status:"));

    let (code, _, _) = run_json(&profile, &["tag", "add", "dogfood"]);
    assert_eq!(code, 0);
    let (code, tag_list, stderr) = run_human(&profile, &["tag", "list"]);
    assert_eq!(code, 0, "tag list failed: {stderr}");
    assert_bounded_human(&tag_list);
    assert!(tag_list.contains("dogfood"));
    assert!(!tag_list.contains("Automation Dogfood"));
    assert!(!tag_list.contains("templates"));
    assert!(!tag_list.contains("saved_filters"));

    let (code, project_list, stderr) = run_human(&profile, &["project", "list"]);
    assert_eq!(code, 0, "project list failed: {stderr}");
    assert_bounded_human(&project_list);
    assert!(project_list.contains("Automation Dogfood") || project_list.contains("Human Project"));
    assert!(!project_list.contains("dogfood") || project_list.contains("projects"));
    assert!(!project_list.contains("templates"));
    assert!(!project_list.contains("saved_filters"));

    // Reminder list is empty until remind_at is set; still must stay concise.
    let (code, reminder_list, stderr) =
        run_human(&profile, &["reminder", "list", "--task-id", &task_id]);
    assert_eq!(
        code, 0,
        "reminder list failed: {stderr} stdout={reminder_list}"
    );
    assert_bounded_human(&reminder_list);
    assert!(
        reminder_list.contains("no reminders") || reminder_list.contains("reminders"),
        "{reminder_list}"
    );

    let (code, plan_human, stderr) =
        run_human(&profile, &["plan", "daily", "--date", "2030-01-15"]);
    assert_eq!(code, 0, "daily plan failed: {stderr}");
    assert_bounded_human(&plan_human);
    assert!(plan_human.contains("daily plan"));
    assert!(!plan_human.contains("focus_task_ids"));

    let export_path = root.join("tasks.json");
    let (code, export_human, stderr) = run_human(
        &profile,
        &[
            "data",
            "export",
            "--format",
            "json",
            "--output",
            export_path.to_str().unwrap(),
        ],
    );
    assert_eq!(code, 0, "export human failed: {stderr}");
    assert_bounded_human(&export_human);
    assert!(export_human.contains("wrote "));
    assert!(export_human.contains("bytes)"));
    assert!(export_path.is_file());

    // Strict JSON remains one value and still carries the full mutation snapshot.
    let (code, again, _) = run_json(&profile, &["project", "add", "Json Still Full"]);
    assert_eq!(code, 0, "{again}");
    assert!(again.pointer("/event/snapshot").is_some());
    assert!(again.pointer("/event/operation_id").is_some());
    assert_eq!(
        again["event"]["primary"]["resource_type"].as_str(),
        Some("project")
    );
    let _ = project_id;
    let _ = project_op;

    // Strict JSON error shape is unchanged.
    let (code, err, _) = run_json(&profile, &["task", "delete", &task_id]);
    assert_ne!(code, 0);
    assert_eq!(err["error"]["code"], "confirmation_required");

    fs::remove_dir_all(root).unwrap();
}

//! Process-level Wave 2 CLI catalog and ergonomic command tests.

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

use junban_server::{LocalApiOwner, TOKEN_FILE};
use junban_storage::ProfileOwner;
use serde_json::Value;

fn unique_temp(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "junban-cli-wave2-{label}-{}-{}",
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

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .worker_threads(2)
        .build()
        .unwrap()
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
    let dumped = format!("{value}");
    assert!(!dumped.contains("Bearer "));
    assert!(!dumped.contains(&"77".repeat(32)));
    (code, value, stderr)
}

fn extract_task_id(created: &Value, profile: &Path) -> String {
    let candidates = [
        created.pointer("/event/entity_id").and_then(Value::as_str),
        created.pointer("/event/task_id").and_then(Value::as_str),
        created
            .pointer("/event/payload/task/id")
            .and_then(Value::as_str),
        created
            .pointer("/event/summary/task_id")
            .and_then(Value::as_str),
        created.pointer("/task/id").and_then(Value::as_str),
    ];
    for candidate in candidates.into_iter().flatten() {
        if uuid::Uuid::parse_str(candidate).is_ok() {
            return candidate.to_owned();
        }
    }
    let (code, listed, _) = run_json(profile, &["task", "list", "--search", "Wave2 task"]);
    assert_eq!(code, 0, "list failed: {listed}");
    listed["tasks"][0]["id"]
        .as_str()
        .expect("task id present")
        .to_owned()
}

#[test]
fn tools_list_json_is_versioned_and_deterministic() {
    let root = unique_temp("tools-list");
    let profile = root.join("profile");
    write_token(&profile);

    let (code_a, value_a, _) = run_json(&profile, &["tools", "list"]);
    let (code_b, value_b, _) = run_json(&profile, &["tools", "list"]);
    assert_eq!(code_a, 0);
    assert_eq!(code_b, 0);
    assert_eq!(value_a["version"], 1);
    assert_eq!(value_a["tools"].as_array().unwrap().len(), 88);
    assert_eq!(value_a, value_b);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn task_project_tag_export_backup_round_trip_on_temporary_owner() {
    let root = unique_temp("task-roundtrip");
    let profile = root.join("profile");
    write_token(&profile);

    let (code, created, _) = run_json(
        &profile,
        &["task", "add", "Wave2 task", "--due-date", "2030-01-15"],
    );
    assert_eq!(code, 0, "create failed: {created}");
    let task_id = extract_task_id(&created, &profile);

    let (code, got, _) = run_json(&profile, &["task", "get", &task_id]);
    assert_eq!(code, 0, "get failed: {got}");
    let title = got
        .pointer("/task/title")
        .or_else(|| got.get("title"))
        .cloned()
        .unwrap_or(Value::Null);
    assert_eq!(title, "Wave2 task");

    let (code, _, _) = run_json(&profile, &["task", "complete", &task_id]);
    assert_eq!(code, 0);
    let (code, _, _) = run_json(&profile, &["task", "uncomplete", &task_id]);
    assert_eq!(code, 0);

    let (code, project, _) = run_json(&profile, &["project", "add", "Wave2 Project"]);
    assert_eq!(code, 0, "project add failed: {project}");

    let (code, tag, _) = run_json(&profile, &["tag", "add", "wave2"]);
    assert_eq!(code, 0, "tag add failed: {tag}");

    let (code, settings, _) =
        run_json(&profile, &["tool", "call", "get_settings", "--input", "{}"]);
    assert_eq!(code, 0, "settings failed: {settings}");

    let (code, plan, _) = run_json(&profile, &["plan", "daily"]);
    assert_eq!(code, 0, "daily plan failed: {plan}");

    let export_path = root.join("tasks.json");
    let (code, exported, _) = run_json(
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
    assert_eq!(code, 0, "export failed: {exported}");
    assert!(export_path.is_file());
    assert!(fs::metadata(&export_path).unwrap().len() > 0);

    let backup_path = root.join("profile.junban-backup");
    let (code, backup, _) = run_json(
        &profile,
        &["data", "backup", "--output", backup_path.to_str().unwrap()],
    );
    assert_eq!(code, 0, "backup failed: {backup}");
    assert!(backup_path.is_file());

    let (code, err, _) = run_json(&profile, &["task", "delete", &task_id]);
    assert_ne!(code, 0);
    assert_eq!(err["error"]["code"], "confirmation_required");

    let (code, _, _) = run_json(
        &profile,
        &["task", "delete", &task_id, "--confirm", "delete"],
    );
    assert_eq!(code, 0);

    let owner = ProfileOwner::open(&profile).expect("lock released");
    drop(owner);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn discovered_owner_task_list_keeps_single_lock() {
    let root = unique_temp("discovered-list");
    let profile = root.join("profile");
    write_token(&profile);
    // Keep the runtime alive for the owner's serve task.
    let rt = runtime();
    let owner = rt.block_on(LocalApiOwner::start(profile.clone())).unwrap();
    // Wait until the owner accepts health probes before spawning the CLI process.
    rt.block_on(async {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let url = format!("{}/api/v1/health", owner.base_url());
        let host = owner.base_url().trim_start_matches("http://").to_owned();
        for _ in 0..50 {
            if let Ok(response) = client.get(&url).header("Host", &host).send().await
                && response.status().is_success()
            {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("owner health never became ready");
    });

    let (code, listed, _) = run_json(&profile, &["task", "list"]);
    assert_eq!(code, 0, "list failed: {listed}");

    assert!(matches!(
        ProfileOwner::open(&profile),
        Err(junban_storage::OpenError::AlreadyOwned)
    ));
    rt.block_on(owner.shutdown());
    drop(rt);
    let reopened = ProfileOwner::open(&profile).unwrap();
    drop(reopened);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn malformed_input_and_dates_fail_closed() {
    let root = unique_temp("bad-input");
    let profile = root.join("profile");
    write_token(&profile);

    let (code, err, _) = run_json(
        &profile,
        &["tool", "call", "create_task", "--input", "[1,2,3]"],
    );
    assert_ne!(code, 0);
    assert_eq!(err["error"]["code"], "invalid_input_json");

    let (code, err, _) = run_json(
        &profile,
        &[
            "tool",
            "call",
            "get_task",
            "--input",
            r#"{"task_id":"nope"}"#,
        ],
    );
    assert_ne!(code, 0);
    assert_eq!(err["error"]["code"], "invalid_id");

    let (code, err, _) = run_json(&profile, &["task", "add", "x", "--due-date", "15-01-2030"]);
    assert_ne!(code, 0);
    assert_eq!(err["error"]["code"], "invalid_date");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn at_file_input_works_for_tool_call() {
    let root = unique_temp("at-file");
    let profile = root.join("profile");
    write_token(&profile);
    let input_path = root.join("create.json");
    fs::write(&input_path, r#"{"title":"From file"}"#).unwrap();

    let (code, created, _) = run_json(
        &profile,
        &[
            "tool",
            "call",
            "create_task",
            "--input",
            &format!("@{}", input_path.display()),
        ],
    );
    assert_eq!(code, 0, "create via @file failed: {created}");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn restore_requires_confirm_and_never_prints_binary() {
    let root = unique_temp("restore-confirm");
    let profile = root.join("profile");
    write_token(&profile);
    let fake = root.join("missing.junban-backup");

    let (code, err, _) = run_json(
        &profile,
        &["data", "restore", "--input", fake.to_str().unwrap()],
    );
    assert_ne!(code, 0);
    assert_eq!(err["error"]["code"], "confirmation_required");
    fs::remove_dir_all(root).unwrap();
}

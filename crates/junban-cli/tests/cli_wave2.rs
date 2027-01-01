//! Process-level CLI catalog and ergonomic command tests.

use std::{
    fs,
    net::TcpListener as StdTcpListener,
    path::Path,
    process::{Command, Stdio},
    thread,
    time::Duration,
};

use junban_server::{LocalApiOwner, TOKEN_FILE};
use junban_storage::ProfileOwner;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[path = "../../../tests/support/temp_dir.rs"]
mod temp_dir;
use temp_dir::unique_temp;

fn write_token(profile: &Path) {
    junban_storage::ensure_private_dir(profile).unwrap();
    junban_storage::write_private_file(
        &profile.join(TOKEN_FILE),
        format!("{}\n", "77".repeat(32)).as_bytes(),
    )
    .unwrap();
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
    run_json_in(profile, None, args)
}

fn run_json_in(profile: &Path, cwd: Option<&Path>, args: &[&str]) -> (i32, Value, String) {
    let mut command = junban();
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    let output = command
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

async fn read_http_request(socket: &mut tokio::net::TcpStream) -> Vec<u8> {
    let mut request = Vec::new();
    let mut buffer = [0_u8; 4096];
    let header_end = loop {
        let read = socket.read(&mut buffer).await.unwrap();
        assert!(read > 0, "connection closed before headers");
        request.extend_from_slice(&buffer[..read]);
        if let Some(index) = request.windows(4).position(|window| window == b"\r\n\r\n") {
            break index + 4;
        }
    };
    let headers = String::from_utf8_lossy(&request[..header_end]);
    let content_len = headers
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().unwrap())
        })
        .unwrap_or(0);
    while request.len() < header_end + content_len {
        let read = socket.read(&mut buffer).await.unwrap();
        assert!(read > 0, "connection closed before body");
        request.extend_from_slice(&buffer[..read]);
    }
    request
}

fn idempotency_key(request: &[u8]) -> String {
    String::from_utf8_lossy(request)
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("idempotency-key"))
        .expect("a mutation must carry its operation ID")
        .1
        .trim()
        .to_owned()
}

async fn write_json_response(socket: &mut tokio::net::TcpStream, body: &str) {
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    socket.write_all(response.as_bytes()).await.unwrap();
}

async fn write_chunked_json(
    socket: &mut tokio::net::TcpStream,
    status: &str,
    json: &str,
    size: usize,
    oversized: bool,
) {
    let headers = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n{json}\r\n",
        json.len(),
    );
    socket.write_all(headers.as_bytes()).await.unwrap();
    let padding = [b' '; 64 * 1024];
    let mut remaining = size - json.len();
    let write_padding = async {
        while remaining > 0 {
            let take = remaining.min(padding.len());
            socket.write_all(format!("{take:x}\r\n").as_bytes()).await?;
            socket.write_all(&padding[..take]).await?;
            socket.write_all(b"\r\n").await?;
            remaining -= take;
        }
        socket.write_all(b"0\r\n\r\n").await
    };
    if let Err(error) = write_padding.await {
        assert!(oversized, "body disconnected at exact boundary: {error}");
    }
}

async fn accept_health(listener: &tokio::net::TcpListener) {
    let (mut socket, _) = listener.accept().await.unwrap();
    let request = read_http_request(&mut socket).await;
    assert!(String::from_utf8_lossy(&request).starts_with("GET /api/v1/health "));
    assert!(!String::from_utf8_lossy(&request).contains("Authorization:"));
    write_json_response(&mut socket, r#"{"status":"ok","instance_id":"fake"}"#).await;
}

fn explicit_command(server: &str, credential: &Path) -> Command {
    let mut command = junban();
    command.args([
        "--json",
        "--server",
        server,
        "--credential-file",
        credential.to_str().unwrap(),
    ]);
    command
}

fn fake_listener() -> (StdTcpListener, String) {
    let listener = StdTcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = format!("http://{}", listener.local_addr().unwrap());
    (listener, server)
}

fn extract_task_id(created: &Value, profile: &Path) -> String {
    let candidates = [
        created.pointer("/event/entity_id").and_then(Value::as_str),
        created.pointer("/event/task_id").and_then(Value::as_str),
        created
            .pointer("/event/payload/task/id")
            .and_then(Value::as_str),
        created
            .pointer("/event/snapshot/task/id")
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
fn desktop_hosts_and_revision_are_shared_with_the_discovered_cli() {
    let root = unique_temp("desktop");
    let profile = root.join("profile");
    let web = root.join("web");
    fs::create_dir_all(&web).unwrap();
    fs::write(web.join("index.html"), "Junban").unwrap();
    let rt = runtime();
    let owner = rt
        .block_on(junban_server::HostedOwner::start(
            junban_server::HostedConfig {
                profile_dir: profile.clone(),
                bind: ([127, 0, 0, 1], 0).into(),
                web_dir: Some(web),
                additional_hosts: vec![],
                desktop: true,
                presenter: None,
            },
        ))
        .unwrap();
    let (code, policy, _) = run_json(
        &profile,
        &["server", "hosts", "set", "--host", "desk.example"],
    );
    assert_eq!(code, 0, "{policy}");
    assert_eq!(policy["enabled"], false);
    assert_eq!(policy["custom_hosts"], json!(["desk.example"]));
    assert_eq!(policy["hosts"], policy["cli_hosts"]);
    let origin = format!("http://{}", owner.address);
    let bearer = owner.bootstrap("main", &origin).unwrap();
    let client = reqwest::Client::new();
    let (code, created) = run_tool(&profile, "create_task", json!({"title":"from CLI"}));
    assert_eq!(code, 0, "{created}");
    rt.block_on(async {
        let sync: Value = client
            .get(format!("{origin}/api/v1/sync-state"))
            .bearer_auth(bearer)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(sync["revision"].is_u64());
        assert_eq!(sync["revision"], created["event"]["revision"]);
        let ack: Value = client
            .post(format!("{origin}/api/v1/tasks"))
            .bearer_auth(bearer)
            .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
            .json(&json!({"title":"from desktop"}))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        let (code, sync) = run_tool(&profile, "get_sync_state", json!({}));
        assert_eq!(code, 0, "{sync}");
        assert_eq!(sync["revision"], ack["event"]["revision"]);
        let (code, read, _) = run_json(&profile, &["task", "list", "--search", "from desktop"]);
        assert_eq!(code, 0, "{read}");
        assert_eq!(read["tasks"][0]["title"], "from desktop");
    });
    let (code, cleared, _) = run_json(&profile, &["server", "hosts", "set", "--clear"]);
    assert_eq!(code, 0, "{cleared}");
    assert_eq!(cleared["custom_hosts"], json!([]));
    assert_eq!(cleared["enabled"], false);
    rt.block_on(owner.shutdown()).unwrap();
    fs::remove_dir_all(root).unwrap();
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
    assert_eq!(value_a["tools"].as_array().unwrap().len(), 87);
    assert_eq!(value_a, value_b);
    fs::remove_dir_all(root).unwrap();
}

fn run_tool(profile: &Path, name: &str, arguments: Value) -> (i32, Value) {
    let (status, body, stderr) = run_json(
        profile,
        &["tool", "call", name, "--input", &arguments.to_string()],
    );
    assert!(stderr.is_empty(), "{name}: {stderr}");
    (status, body)
}

#[test]
fn replan_delete_requires_confirmation_but_move_does_not() {
    let root = unique_temp("replan-confirm");
    let profile = root.join("profile");
    write_token(&profile);
    let preview = || {
        let (status, result) = run_tool(&profile, "preview_replan_time_blocks", json!({}));
        assert_eq!(status, 0, "{result}");
        result
    };
    let yesterday = preview()["as_of_date"]
        .as_str()
        .unwrap()
        .parse::<jiff::civil::Date>()
        .unwrap()
        .yesterday()
        .unwrap()
        .to_string();
    let create = || {
        let (status, result) = run_tool(
            &profile,
            "create_time_block",
            json!({
                "title":"Replan me", "date":yesterday, "start":"09:00", "end":"10:00", "time_zone":"UTC"
            }),
        );
        assert_eq!(status, 0, "{result}");
    };
    let replan_input = |action: &str, preview: &Value| {
        json!({
            "action": action,
            "expected_as_of_date": preview["as_of_date"],
            "expected_candidate_ids": preview["candidate_ids"],
        })
    };

    create();
    let first = preview();
    assert_eq!(first["candidate_ids"].as_array().unwrap().len(), 1);
    let (status, moved) = run_tool(
        &profile,
        "replan_time_blocks",
        replan_input("move_to_today", &first),
    );
    assert_eq!(status, 0, "{moved}");
    assert_eq!(preview()["candidate_ids"], json!([]));
    create();
    let next = preview();
    assert_eq!(next["candidate_ids"].as_array().unwrap().len(), 1);
    let mut delete = replan_input("delete", &next);
    let (status, rejected) = run_tool(&profile, "replan_time_blocks", delete.clone());
    assert_eq!(status, 2, "{rejected}");
    assert_eq!(rejected["error"]["code"], "confirmation_required");
    assert_eq!(preview()["candidate_ids"], next["candidate_ids"]);
    delete["confirm"] = json!("delete");
    let (status, deleted) = run_tool(&profile, "replan_time_blocks", delete);
    assert_eq!(status, 0, "{deleted}");
    assert_eq!(preview()["candidate_ids"], json!([]));
    fs::remove_dir_all(root).unwrap();
}

fn close_delimited_response(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}"
    )
}

#[tokio::test]
async fn empty_created_response_reconciles_once_with_the_original_operation() {
    // EOF after the headers is a clean HTTP end, but lacks the promised receipt.
    assert_create_reconciles_once(|_| close_delimited_response("201 Created", "")).await;
}

#[tokio::test]
async fn create_reconciles_unexpected_no_content() {
    assert_create_reconciles_once(|_| close_delimited_response("204 No Content", "")).await;
}

#[tokio::test]
async fn create_reconciles_missing_event() {
    assert_create_reconciles_once(|_| close_delimited_response("201 Created", "{}")).await;
}

fn creation_receipt(key: &str) -> Value {
    json!({"event": {
        "operation_id": key, "revision": 1, "event_type": "task.created",
        "occurred_at": "2026-07-23T10:00:00Z", "affected": {},
        "resync": {"tasks": false, "catalog": false, "settings": false}
    }})
}

#[tokio::test]
async fn create_reconciles_incomplete_event_envelope() {
    assert_create_reconciles_once(|key| {
        let body = json!({"event": {"operation_id": key, "revision": 1}});
        close_delimited_response("201 Created", &body.to_string())
    })
    .await;
}

#[tokio::test]
async fn create_reconciles_receipt_for_another_operation() {
    assert_create_reconciles_once(|_| {
        let other = "11111111-1111-4111-8111-111111111111";
        let body = creation_receipt(other);
        close_delimited_response("201 Created", &body.to_string())
    })
    .await;
}

#[tokio::test]
async fn create_reconciles_receipt_without_revision() {
    assert_create_reconciles_once(|key| {
        let mut body = creation_receipt(key);
        body["event"].as_object_mut().unwrap().remove("revision");
        close_delimited_response("201 Created", &body.to_string())
    })
    .await;
}

async fn assert_create_reconciles_once(invalid_reply: fn(&str) -> String) {
    let root = unique_temp("unconfirmed-create");
    let credential = root.join("agent.token");
    fs::write(&credential, "fixture-bearer\n").unwrap();
    let (listener, url) = fake_listener();
    let server = tokio::spawn(async move {
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        accept_health(&listener).await;
        for replay_succeeds in [true, false] {
            let mut keys = Vec::new();
            for attempt in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let request = read_http_request(&mut socket).await;
                assert!(request.starts_with(b"POST /api/v1/tasks "));
                keys.push(idempotency_key(&request));
                let response = if attempt == 1 && replay_succeeds {
                    let body = creation_receipt(&keys[0]);
                    close_delimited_response("201 Created", &body.to_string())
                } else {
                    invalid_reply(&keys[0])
                };
                socket.write_all(response.as_bytes()).await.unwrap();
            }
            assert_eq!(keys[0], keys[1], "retry must reuse the operation ID");
        }
    });
    let mut session = junban_cli::Session::connect(junban_cli::TargetOptions {
        server: Some(url),
        credential_file: Some(credential),
        profile_dir: root.join("unused-profile"),
    })
    .await
    .unwrap();
    let result = session
        .call_tool("create_task", json!({"title": "Pick up bread"}))
        .await
        .unwrap();
    assert_eq!(result.value["event"]["revision"], 1);
    assert_eq!(
        result.value["event"]["operation_id"],
        result.operation_id.unwrap()
    );
    let error = session
        .call_tool("create_task", json!({"title": "Get milk"}))
        .await
        .unwrap_err();
    assert_eq!(error.code(), "http_decode_failed");
    server.await.unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn lost_host_policy_response_does_not_replay_an_unkeyed_replacement() {
    let root = unique_temp("host-policy-reply");
    let credential = root.join("agent.token");
    fs::write(&credential, "fixture-bearer\n").unwrap();
    let (listener, url) = fake_listener();
    let server = tokio::spawn(async move {
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        accept_health(&listener).await;
        for body in ["", "{"] {
            let (mut socket, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut socket).await;
            assert!(request.starts_with(b"PUT "));
            assert!(
                !String::from_utf8_lossy(&request)
                    .to_ascii_lowercase()
                    .contains("idempotency-key:")
            );
            // The owner committed, then a second operator disabled hosting.
            // Only the explicit read should follow the lost or malformed reply.
            write_json_response(&mut socket, body).await;
            drop(socket);
            let (mut socket, _) = listener.accept().await.unwrap();
            let next = read_http_request(&mut socket).await;
            write_json_response(&mut socket, r#"{"hosts":[],"enabled":false}"#).await;
            assert!(next.starts_with(b"GET "), "replayed unkeyed host policy");
        }
    });
    let mut session = junban_cli::Session::connect(junban_cli::TargetOptions {
        server: Some(url),
        credential_file: Some(credential),
        profile_dir: root.join("unused-profile"),
    })
    .await
    .unwrap();
    for _ in 0..2 {
        let error = session
            .call_tool(
                "put_allowed_hosts",
                json!({"hosts":["temp.invalid"],"enabled":true}),
            )
            .await
            .unwrap_err();
        assert_eq!(error.code(), "http_decode_failed");
        let current = session
            .call_tool("get_allowed_hosts", json!({}))
            .await
            .unwrap();
        assert_eq!(current.value["enabled"], false);
    }
    server.await.unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn busy_refusal_only_describes_the_attempt_that_was_refused() {
    let root = unique_temp("busy-replay");
    let credential = root.join("agent.token");
    fs::write(&credential, "fixture-bearer\n").unwrap();
    let (listener, url) = fake_listener();
    let server = tokio::spawn(async move {
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        accept_health(&listener).await;
        let mut keys = Vec::new();
        for code in ["storage_unavailable", "storage_busy", "storage_busy"] {
            let (mut socket, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut socket).await;
            keys.push(idempotency_key(&request));
            let body =
                json!({"error": {"code": code, "message": code, "retryable": true}}).to_string();
            write_chunked_json(
                &mut socket,
                "503 Service Unavailable",
                &body,
                body.len(),
                false,
            )
            .await;
        }
        keys
    });
    let mut session = junban_cli::Session::connect(junban_cli::TargetOptions {
        server: Some(url),
        credential_file: Some(credential),
        profile_dir: root.join("unused-profile"),
    })
    .await
    .unwrap();
    for expected in ["storage_unavailable", "storage_busy"] {
        let error = session
            .call_tool("create_task", json!({"title": "Pick up bread"}))
            .await
            .unwrap_err();
        assert_eq!(error.code(), expected);
    }
    let keys = server.await.unwrap();
    assert_eq!(
        keys[0], keys[1],
        "reconciliation must keep the operation ID"
    );
    assert_ne!(
        keys[1], keys[2],
        "a new submission is a different operation"
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn chunked_catalog_success_and_error_bodies_enforce_exact_limits() {
    let root = unique_temp("chunked-catalog");
    let credential = root.join("agent.token");
    fs::write(&credential, "previous-bearer\n").unwrap();
    let (listener, server) = fake_listener();
    let statuses = [200, 200, 422, 422, 422, 422];
    let server_thread = thread::spawn(move || {
        runtime().block_on(async move {
            let listener = tokio::net::TcpListener::from_std(listener).unwrap();
            for (index, status) in statuses.into_iter().enumerate() {
                accept_health(&listener).await;
                let (mut socket, _) = listener.accept().await.unwrap();
                assert!(read_http_request(&mut socket).await.starts_with(b"GET /api/v1/profile "));
                if status == 200 {
                    write_chunked_json(&mut socket, "200 OK", "{}", 8 * 1024 * 1024 + index, index == 1).await;
                } else {
                    let body = r#"{"request_id":"fixture-request","error":{"code":"fixture_validation","message":"Invalid input","retryable":false}}"#;
                    let excess = usize::from(index == 5);
                    write_chunked_json(&mut socket, "422 Unprocessable Entity", body, 64 * 1024 + excess, excess != 0).await;
                }
            }
        });
    });
    for (index, (exit, code)) in [
        (0, None),
        (1, Some("response_too_large")),
        (2, Some("fixture_validation")),
        (2, Some("fixture_validation")),
        (2, Some("fixture_validation")),
        (1, Some("response_too_large")),
    ]
    .into_iter()
    .enumerate()
    {
        let output = explicit_command(&server, &credential)
            .args(["tool", "call", "get_profile", "--input", "{}"])
            .output()
            .unwrap();
        let body: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(output.status.code(), Some(exit), "{index}: {body}");
        assert_eq!(body["error"]["code"].as_str(), code);
        if exit == 2 {
            assert_eq!(body["error"]["request_id"], "fixture-request");
            assert_eq!(body["error"]["retryable"], false);
        }
    }
    server_thread.join().unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn relative_artifact_basenames_publish_restore_and_rotate() {
    let root = unique_temp("relative-artifacts");
    let profile = root.join("profile");
    write_token(&profile);
    let run = |args: &[&str]| {
        let (status, body, stderr) = run_json_in(&profile, Some(&root), args);
        assert_eq!(status, 0, "{args:?}: {body}, stderr: {stderr}");
        body
    };
    run(&["task", "add", "Before backup"]);
    run(&[
        "data",
        "export",
        "--format",
        "json",
        "--output",
        "tasks.json",
    ]);
    let first = fs::read(root.join("tasks.json")).unwrap();
    let backup = run(&["data", "backup", "--output", "profile.junban-backup"]);
    assert_eq!(backup["output_path"], "profile.junban-backup");
    assert!(backup["bytes_written"].as_u64().unwrap() > 0);
    run(&["task", "add", "After backup"]);
    run(&[
        "data",
        "export",
        "--format",
        "json",
        "--output",
        "./tasks.json",
        "--overwrite",
    ]);
    assert_ne!(fs::read(root.join("tasks.json")).unwrap(), first);
    let restore = run(&[
        "data",
        "restore",
        "--input",
        "profile.junban-backup",
        "--confirm",
        "restore",
    ]);
    assert_eq!(restore["restart_required"], true);
    let listed = run(&["task", "list", "--search", "After backup"]);
    assert_eq!(listed["tasks"], json!([]));
    let rotated = run(&[
        "server",
        "rotate-token",
        "--write-token",
        "rotated.token",
        "--confirm",
        "rotate-token",
    ]);
    assert_eq!(rotated["token_path"], "rotated.token");
    assert!(fs::metadata(root.join("rotated.token")).unwrap().len() > 0);
    assert!(
        !root
            .join("rotated.token.junban-token-rotation.pending.json")
            .exists()
    );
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
    let document: Value = serde_json::from_str(&fs::read_to_string(&export_path).unwrap()).unwrap();
    let task = &document["tasks"][0];
    assert_eq!(task["title"], "Wave2 task");
    assert_eq!(task["due_date"], "2030-01-15");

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

    let (code, created, _) = run_json(&profile, &["task", "add", "Bulk generic"]);
    assert_eq!(code, 0);
    let generic_id = extract_task_id(&created, &profile);
    let missing = format!(r#"{{"task_ids":["{generic_id}"],"action":{{"type":"delete"}}}}"#);
    let (code, error, _) = run_json(
        &profile,
        &["tool", "call", "bulk_tasks", "--input", &missing],
    );
    assert_ne!(code, 0);
    assert_eq!(error["error"]["code"], "confirmation_required");
    let confirmed = format!(
        r#"{{"task_ids":["{generic_id}"],"action":{{"type":"delete"}},"confirm":"delete"}}"#
    );
    let (code, _, _) = run_json(
        &profile,
        &["tool", "call", "bulk_tasks", "--input", &confirmed],
    );
    assert_eq!(code, 0);

    let (code, created, _) = run_json(&profile, &["task", "add", "Bulk human"]);
    assert_eq!(code, 0);
    let human_id = extract_task_id(&created, &profile);
    let (code, _, _) = run_json(
        &profile,
        &[
            "task",
            "bulk",
            "--action",
            "delete",
            "--id",
            &human_id,
            "--confirm",
            "delete",
        ],
    );
    assert_eq!(code, 0);

    let owner = ProfileOwner::open(&profile).expect("lock released");
    drop(owner);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn two_scripts_editing_the_same_revision_commit_only_the_winners_title() {
    let root = unique_temp("simultaneous-edits");
    let profile = root.join("profile");
    write_token(&profile);
    let rt = runtime();
    let owner = rt.block_on(LocalApiOwner::start(profile.clone())).unwrap();
    let (code, created) = run_tool(&profile, "create_task", json!({"title":"未編集"}));
    assert_eq!(code, 0, "{created}");
    let id = created["event"]["affected"]["task_ids"][0]
        .as_str()
        .unwrap();
    let revision = created["event"]["revision"].as_u64().unwrap();

    let start = std::sync::Barrier::new(2);
    let edit = |title| {
        start.wait();
        let input = json!({"task_id":id, "expected_revision":revision, "title":title});
        let (code, body, _) = run_json(
            &profile,
            &["tool", "call", "patch_task", "--input", &input.to_string()],
        );
        (title, code, body)
    };
    let (left, right) = thread::scope(|scope| {
        let left = scope.spawn(|| edit("café"));
        let right = edit("明日");
        (left.join().unwrap(), right)
    });
    let (winner, loser) = if left.1 == 0 {
        (left, right)
    } else {
        (right, left)
    };
    assert_eq!(winner.1, 0, "{}", winner.2);
    assert_ne!(loser.1, 0, "{}", loser.2);
    assert_eq!(loser.2["error"]["code"], "conflict");
    rt.block_on(owner.shutdown());

    let (code, read, _) = run_json(&profile, &["task", "list"]);
    assert_eq!(code, 0, "{read}");
    assert_eq!(read["tasks"][0]["id"], id);
    assert_eq!(read["tasks"][0]["title"], winner.0);
    assert_eq!(read["tasks"][0]["revision"], revision + 1);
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
fn json_intent_turns_clap_failures_into_one_redacted_json_error() {
    let cases: &[&[&str]] = &[
        &["--json", "unknown-command", "inline-secret-value"],
        &["unknown-command", "--json"],
        &["task", "list", "--limit", "not-a-number", "--json"],
        &["status", "--data-dir", "--json"],
    ];
    for args in cases {
        let output = junban()
            .args(*args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(2), "args={args:?}");
        assert!(output.stderr.is_empty(), "args={args:?}");
        let stdout = String::from_utf8(output.stdout).unwrap();
        assert_eq!(stdout.lines().count(), 1, "args={args:?}");
        let value: Value = serde_json::from_str(stdout.trim()).unwrap();
        assert_eq!(value["error"]["code"], "argument_parse_failed");
        assert_eq!(value["usage"], "junban --help");
        assert!(!stdout.contains("inline-secret-value"));
        assert!(!stdout.contains("not-a-number"));
    }

    let help = junban().arg("--help").output().unwrap();
    assert!(help.status.success());
    assert!(String::from_utf8_lossy(&help.stdout).contains("Usage:"));
    let human_error = junban().arg("unknown-command").output().unwrap();
    assert!(!human_error.status.success());
    assert!(human_error.stdout.is_empty());
    assert!(String::from_utf8_lossy(&human_error.stderr).contains("Usage:"));
}

#[test]
fn json_help_and_version_are_successful_information() {
    for (args, key, expected) in [
        (
            &["--json", "plan", "calendar", "--help"][..],
            "help",
            "--from",
        ),
        (
            &["--json", "--version"][..],
            "version",
            env!("CARGO_PKG_VERSION"),
        ),
    ] {
        let output = junban().args(args).output().unwrap();
        assert!(output.status.success());
        assert!(output.stderr.is_empty());
        let stdout = String::from_utf8(output.stdout).unwrap();
        assert_eq!(stdout.lines().count(), 1);
        let value: Value = serde_json::from_str(&stdout).unwrap();
        assert!(value[key].as_str().unwrap().contains(expected));
        assert!(value.get("error").is_none());
    }
}

#[test]
fn empty_task_edit_is_a_usage_error_before_connecting() {
    let output = junban()
        .args([
            "--json",
            "--server",
            "http://127.0.0.1:1",
            "task",
            "edit",
            "00000000-0000-4000-8000-000000000001",
        ])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stderr.is_empty());
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["error"]["code"], "task_edit_empty");
    assert!(
        value["error"]["message"]
            .as_str()
            .unwrap()
            .contains("supply at least one field")
    );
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

#[test]
fn rotation_existing_target_fails_before_authorized_request() {
    let root = unique_temp("rotation-existing");
    let credential = root.join("operator.token");
    fs::write(&credential, "previous-bearer\n").unwrap();
    let destination = root.join("rotated.token");
    fs::write(&destination, b"unrelated").unwrap();
    let (listener, server) = fake_listener();
    let server_thread = thread::spawn(move || {
        runtime().block_on(async move {
            let listener = tokio::net::TcpListener::from_std(listener).unwrap();
            accept_health(&listener).await;
            assert!(
                tokio::time::timeout(Duration::from_millis(300), listener.accept())
                    .await
                    .is_err(),
                "an authorized rotation request was sent"
            );
        });
    });

    let output = explicit_command(&server, &credential)
        .args([
            "server",
            "rotate-token",
            "--write-token",
            destination.to_str().unwrap(),
            "--confirm",
            "rotate-token",
        ])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stderr.is_empty());
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["error"]["code"], "token_path_exists");
    assert_eq!(fs::read(&destination).unwrap(), b"unrelated");
    server_thread.join().unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn rotation_commit_drop_then_separate_process_resumes_exact_receipt() {
    let root = unique_temp("rotation-resume");
    let credential = root.join("operator.token");
    fs::write(&credential, "previous-bearer\n").unwrap();
    let destination = root.join("rotated.token");
    let (listener, server) = fake_listener();
    let server_thread = thread::spawn(move || {
        runtime().block_on(async move {
            let listener = tokio::net::TcpListener::from_std(listener).unwrap();
            let mut keys = Vec::new();
            for _ in 0..2 {
                if keys.is_empty() {
                    accept_health(&listener).await;
                }
                let (mut socket, _) = listener.accept().await.unwrap();
                let request = read_http_request(&mut socket).await;
                let text = String::from_utf8_lossy(&request);
                assert!(text.starts_with("POST /api/v1/auth/rotate "));
                assert!(
                    text.to_ascii_lowercase()
                        .contains("authorization: bearer previous-bearer")
                );
                keys.push(idempotency_key(&request));
                // Commit is modeled by remembering the receipt, then dropping both
                // response attempts from the first CLI process.
                drop(socket);
            }
            accept_health(&listener).await;
            let (mut socket, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut socket).await;
            let key = idempotency_key(&request);
            assert_eq!(keys, vec![key.clone(), key]);
            write_json_response(&mut socket, r#"{"token":"exact-receipt-token"}"#).await;
        });
    });

    let generic_input = format!(
        r#"{{"write_token":"{}","confirm":"rotate-token"}}"#,
        destination.display()
    );
    let first = explicit_command(&server, &credential)
        .args(["tool", "call", "rotate_token", "--input", &generic_input])
        .output()
        .unwrap();
    assert!(!first.status.success());
    let first_json: Value = serde_json::from_slice(&first.stdout).unwrap();
    assert_eq!(
        first_json["error"]["code"],
        "token_rotation_outcome_unknown"
    );
    assert_eq!(fs::metadata(&destination).unwrap().len(), 0);

    let second = explicit_command(&server, &credential)
        .args([
            "server",
            "rotate-token",
            "--write-token",
            destination.to_str().unwrap(),
            "--confirm",
            "rotate-token",
        ])
        .output()
        .unwrap();
    assert!(
        second.status.success(),
        "stderr={}",
        String::from_utf8_lossy(&second.stderr)
    );
    let result: Value = serde_json::from_slice(&second.stdout).unwrap();
    assert_eq!(result["token_path"], destination.to_str().unwrap());
    assert!(result.get("token").is_none());
    assert_eq!(
        fs::read_to_string(&destination).unwrap(),
        "exact-receipt-token\n"
    );
    assert!(
        !root
            .join("rotated.token.junban-token-rotation.pending.json")
            .exists()
    );
    server_thread.join().unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn restore_body_drop_is_one_request_and_reports_outcome_unknown() {
    assert_unconfirmed_restore(None);
}

#[test]
fn restore_without_content_is_not_confirmed() {
    assert_unconfirmed_restore(Some(close_delimited_response("204 No Content", "")));
}

#[test]
fn restore_without_restart_flag_is_not_confirmed() {
    assert_unconfirmed_restore(Some(close_delimited_response("200 OK", "{}")));
}

#[test]
fn restore_with_negative_restart_flag_is_not_confirmed() {
    assert_unconfirmed_restore(Some(close_delimited_response(
        "200 OK",
        r#"{"restart_required":false}"#,
    )));
}

fn assert_unconfirmed_restore(reply: Option<String>) {
    let root = unique_temp("restore-unknown");
    let credential = root.join("operator.token");
    fs::write(&credential, "operator-bearer\n").unwrap();
    let backup = root.join("input.junban-backup");
    fs::write(&backup, b"fake-but-nonempty-upload").unwrap();
    let (listener, server) = fake_listener();
    let server_thread = thread::spawn(move || {
        runtime().block_on(async move {
            let listener = tokio::net::TcpListener::from_std(listener).unwrap();
            accept_health(&listener).await;
            let (mut socket, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut socket).await;
            let text = String::from_utf8_lossy(&request);
            assert!(text.starts_with("POST /api/v1/backup/restore "));
            assert!(text.ends_with("fake-but-nonempty-upload"));
            if let Some(response) = reply {
                socket.write_all(response.as_bytes()).await.unwrap();
            }
            drop(socket);
            assert!(
                tokio::time::timeout(Duration::from_millis(300), listener.accept())
                    .await
                    .is_err(),
                "restore was retried"
            );
        });
    });

    let output = explicit_command(&server, &credential)
        .args([
            "data",
            "restore",
            "--input",
            backup.to_str().unwrap(),
            "--confirm",
            "restore",
        ])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(output.stderr.is_empty());
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["error"]["code"], "restore_outcome_unknown");
    let message = value["error"]["message"].as_str().unwrap();
    assert!(message.contains("Restart Junban"));
    assert!(message.contains("maintenance/recovery status"));
    server_thread.join().unwrap();
    fs::remove_dir_all(root).unwrap();
}

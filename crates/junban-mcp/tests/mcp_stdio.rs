//! Real stdio MCP protocol tests for tools/resources/prompts lifecycle.

use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    time::{Duration, Instant},
};

use junban_server::{LocalApiOwner, TOKEN_FILE, mint_automation_token};
use serde_json::{Value, json};
use uuid::Uuid;

const LOCK_FILE: &str = "profile.lock";

#[path = "../../../tests/support/temp_dir.rs"]
mod temp_dir;
use temp_dir::unique_temp;

fn write_operator_token(profile: &Path) {
    junban_storage::ensure_private_dir(profile).unwrap();
    junban_storage::write_private_file(
        &profile.join(TOKEN_FILE),
        format!("{}\n", "77".repeat(32)).as_bytes(),
    )
    .unwrap();
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .worker_threads(2)
        .build()
        .unwrap()
}

fn operator_token(profile: &Path) -> String {
    fs::read_to_string(profile.join(TOKEN_FILE))
        .unwrap()
        .trim()
        .to_owned()
}

fn spawn_mcp_local(profile: &Path) -> (Child, ChildStdin, BufReader<ChildStdout>) {
    spawn_mcp_local_with_exports(profile, None)
}

/// The default a host gets when it does not pass `--allow-writes`.
fn spawn_mcp_without_writes(profile: &Path) -> (Child, ChildStdin, BufReader<ChildStdout>) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_junban-mcp"))
        .arg("--data-dir")
        .arg(profile)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn junban-mcp");
    let stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    (child, stdin, BufReader::new(stdout))
}

fn private_export_dir(root: &Path) -> PathBuf {
    let path = root.join("exports");
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.recursive(false).create(&path).unwrap();
    path
}

fn spawn_mcp_local_with_exports(
    profile: &Path,
    export_dir: Option<&Path>,
) -> (Child, ChildStdin, BufReader<ChildStdout>) {
    let mut command = Command::new(env!("CARGO_BIN_EXE_junban-mcp"));
    command.arg("--data-dir").arg(profile).arg("--allow-writes");
    if let Some(directory) = export_dir {
        command.arg("--export-dir").arg(directory);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn junban-mcp");
    let stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    (child, stdin, BufReader::new(stdout))
}

fn spawn_mcp_explicit(
    profile: &Path,
    base_url: &str,
    credential_file: &Path,
    export_dir: Option<&Path>,
) -> (Child, ChildStdin, BufReader<ChildStdout>) {
    let mut command = Command::new(env!("CARGO_BIN_EXE_junban-mcp"));
    command.args([
        "--data-dir",
        profile.to_str().unwrap(),
        "--server",
        base_url,
        "--credential-file",
        credential_file.to_str().unwrap(),
        "--allow-writes",
    ]);
    if let Some(directory) = export_dir {
        command.arg("--export-dir").arg(directory);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn explicit junban-mcp");
    let stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    (child, stdin, BufReader::new(stdout))
}

fn read_rpc_line(reader: &mut impl BufRead, deadline: Instant) -> Value {
    let mut line = String::new();
    loop {
        line.clear();
        if Instant::now() > deadline {
            panic!("timed out waiting for MCP stdout frame");
        }
        match reader.read_line(&mut line) {
            Ok(0) => panic!("MCP stdout closed before response"),
            Ok(_) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                assert!(
                    !trimmed.contains("Bearer "),
                    "stdout must not contain bearer material: {trimmed}"
                );
                assert!(
                    !trimmed.contains(&"77".repeat(32)),
                    "stdout must not contain operator token"
                );
                assert!(
                    !trimmed.contains("jba_"),
                    "stdout must not contain automation token material"
                );
                return serde_json::from_str(trimmed).unwrap_or_else(|error| {
                    panic!("invalid MCP JSON line {trimmed:?}: {error}");
                });
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(error) => panic!("read MCP stdout: {error}"),
        }
    }
}

fn write_rpc(stdin: &mut impl Write, value: &Value) {
    writeln!(stdin, "{value}").unwrap();
    stdin.flush().unwrap();
}

fn initialize(stdin: &mut impl Write, reader: &mut impl BufRead, deadline: Instant) -> Value {
    initialize_with(stdin, reader, deadline, json!({}))
}

fn initialize_with(
    stdin: &mut impl Write,
    reader: &mut impl BufRead,
    deadline: Instant,
    capabilities: Value,
) -> Value {
    const VERSION: &str = "2025-11-25";
    write_rpc(
        stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": VERSION,
                "capabilities": capabilities,
                "clientInfo": {"name": "junban-wave3-test", "version": "0.0.0"}
            }
        }),
    );
    let init = read_rpc_line(reader, deadline);
    assert_eq!(init["id"], 1);
    assert_eq!(init["result"]["protocolVersion"], VERSION, "{init}");
    write_rpc(
        stdin,
        &json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }),
    );
    init
}

fn rpc(
    stdin: &mut impl Write,
    reader: &mut impl BufRead,
    deadline: Instant,
    id: u64,
    method: &str,
    params: Value,
) -> Value {
    write_rpc(
        stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }),
    );
    let response = read_rpc_line(reader, deadline);
    assert_eq!(response["id"], id, "{response}");
    response
}

fn tool_error(response: &Value) -> Value {
    let result = &response["result"];
    assert_eq!(result["isError"], true, "{response}");
    assert!(result.get("structuredContent").is_none(), "{response}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

fn create_scoped_credential(profile: &Path, scopes: &[&str], token_path: &Path) -> String {
    let rt = runtime();
    rt.block_on(async {
        let owner = LocalApiOwner::start(profile.to_path_buf())
            .await
            .expect("start owner for credential create");
        let id = create_scoped_credential_at(&owner.base_url(), profile, scopes, token_path).await;
        owner.shutdown().await;
        id
    })
}

async fn create_scoped_credential_at(
    base_url: &str,
    profile: &Path,
    scopes: &[&str],
    token_path: &Path,
) -> String {
    let host = base_url
        .trim_start_matches("http://")
        .trim_start_matches("https://");
    let id = Uuid::now_v7();
    let token = mint_automation_token(&id);
    let body = json!({
        "id": id.to_string(),
        "label": "mcp-agent",
        "scopes": scopes,
        "token": token,
    });
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let response = client
        .post(format!("{base_url}/api/v1/auth/credentials"))
        .header("Host", host)
        .header(
            "Authorization",
            format!("Bearer {}", operator_token(profile)),
        )
        .header("Idempotency-Key", Uuid::now_v7().to_string())
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .expect("create credential");
    assert!(
        response.status().is_success(),
        "create credential failed: {}",
        response.status()
    );
    // Never print the token; tests only keep it on disk for MCP --credential-file.
    fs::write(token_path, format!("{token}\n")).unwrap();
    id.to_string()
}

fn create_scoped_credential_on_url(
    base_url: &str,
    profile: &Path,
    scopes: &[&str],
    token_path: &Path,
) -> String {
    runtime().block_on(create_scoped_credential_at(
        base_url, profile, scopes, token_path,
    ))
}

fn revoke_credential(profile: &Path, base_url: &str, credential_id: &str) {
    let rt = runtime();
    rt.block_on(async {
        let host = base_url.trim_start_matches("http://");
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let response = client
            .delete(format!(
                "{base_url}/api/v1/auth/credentials/{credential_id}"
            ))
            .header("Host", host)
            .header(
                "Authorization",
                format!("Bearer {}", operator_token(profile)),
            )
            .send()
            .await
            .expect("revoke credential");
        assert!(
            response.status().is_success(),
            "revoke failed: {}",
            response.status()
        );
    });
}

fn wait_for_runtime(profile: &Path) -> String {
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        if let Ok(raw) = fs::read_to_string(profile.join("runtime.json"))
            && let Ok(runtime) = serde_json::from_str::<Value>(&raw)
            && let Some(address) = runtime["address"].as_str()
        {
            return format!("http://{address}");
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    panic!("runtime.json not published");
}

fn drain_stdout(mut reader: BufReader<ChildStdout>) {
    std::thread::spawn(move || {
        let mut sink = String::new();
        let _ = reader.read_to_string(&mut sink);
    });
}

fn tool_names(response: &Value) -> Vec<String> {
    response["result"]["tools"]
        .as_array()
        .unwrap_or(&vec![])
        .iter()
        .filter_map(|tool| tool["name"].as_str().map(str::to_owned))
        .collect()
}

fn assert_no_operator_tools(names: &[String]) {
    for forbidden in [
        "rotate_token",
        "restore_backup",
        "list_automation_credentials",
        "revoke_automation_credential",
        "get_diagnostics",
        "clear_diagnostics",
        "get_allowed_hosts",
        "put_allowed_hosts",
        "get_maintenance_status",
        "get_recovery_status",
        "junban_status",
        "get_principal",
    ] {
        assert!(
            !names.iter().any(|name| name == forbidden),
            "operator/internal tool leaked: {forbidden}; names={names:?}"
        );
    }
}

fn extract_task_id(call: &Value) -> String {
    let created = &call["result"]["structuredContent"];
    let candidates = [
        created.pointer("/event/primary/id").and_then(Value::as_str),
        created
            .pointer("/event/snapshot/task/id")
            .and_then(Value::as_str),
        created.pointer("/event/entity_id").and_then(Value::as_str),
        created.pointer("/task/id").and_then(Value::as_str),
        created
            .pointer("/event/affected/task_ids/0")
            .and_then(Value::as_str),
    ];
    for candidate in candidates.into_iter().flatten() {
        if uuid::Uuid::parse_str(candidate).is_ok() {
            return candidate.to_owned();
        }
    }
    panic!("missing task id in {call}");
}

#[test]
fn desktop_owner_and_discovered_mcp_share_mutations_at_the_same_revision() {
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
    let origin = format!("http://{}", owner.address);
    let bearer = owner.bootstrap("main", &origin).unwrap();
    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(10);
    initialize(&mut stdin, &mut reader, deadline);
    let mcp = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        2,
        "tools/call",
        json!({"name":"create_task", "arguments":{"title":"from MCP"}}),
    );
    assert_eq!(mcp["result"]["isError"], false, "{mcp}");
    let id = extract_task_id(&mcp);
    let revision = mcp["result"]["structuredContent"]["event"]["revision"]
        .as_u64()
        .unwrap();
    let from_desktop = rt.block_on(async {
        let client = reqwest::Client::new();
        let head: Value = client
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
        assert!(head["revision"].is_u64());
        assert_eq!(
            head["revision"],
            mcp["result"]["structuredContent"]["event"]["revision"]
        );
        client
            .patch(format!("{origin}/api/v1/tasks/{id}"))
            .bearer_auth(bearer)
            .header("Idempotency-Key", Uuid::new_v4().to_string())
            .json(&json!({"title":"from desktop"}))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()
    });
    let stale = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        5,
        "tools/call",
        json!({"name":"patch_task", "arguments":{
            "task_id":id, "expected_revision":revision, "title":"stale assistant draft"
        }}),
    );
    assert_eq!(tool_error(&stale)["error"]["code"], "conflict");
    let sync = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        3,
        "resources/read",
        json!({"uri":"junban://sync"}),
    );
    let head: Value =
        serde_json::from_str(sync["result"]["contents"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(head["revision"], from_desktop["event"]["revision"]);
    let list = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        4,
        "tools/call",
        json!({"name":"list_tasks", "arguments":{"search":"from desktop"}}),
    );
    assert_eq!(
        list["result"]["structuredContent"]["tasks"][0]["title"],
        "from desktop"
    );
    drop(stdin);
    assert!(child.wait().unwrap().success());
    assert!(matches!(
        junban_storage::ProfileOwner::open(&profile),
        Err(junban_storage::OpenError::AlreadyOwned)
    ));
    rt.block_on(owner.shutdown()).unwrap();
    assert_lock_acquirable(&profile);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn read_only_credential_without_server_never_starts_an_operator_session() {
    let root = unique_temp("read-only-without-server");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let credential = root.join("read-only.token");
    create_scoped_credential(&profile, &["read"], &credential);

    for use_flag in [true, false] {
        let mut command = Command::new(env!("CARGO_BIN_EXE_junban-mcp"));
        command
            .arg("--data-dir")
            .arg(&profile)
            .env_remove("JUNBAN_CREDENTIAL_FILE");
        if use_flag {
            command.arg("--credential-file").arg(&credential);
        } else {
            command.env("JUNBAN_CREDENTIAL_FILE", &credential);
        }
        let output = command.output().expect("run junban-mcp");
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success(), "{stderr}");
        assert!(stderr.contains("require --server"), "{stderr}");
        assert!(output.stdout.is_empty(), "MCP served protocol frames");
        assert!(!profile.join("runtime.json").exists());
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn initialize_capabilities_tools_resources_prompts_and_eof_cleanup() {
    let root = unique_temp("full");
    let profile = root.join("profile");
    write_operator_token(&profile);

    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    let init = initialize(&mut stdin, &mut reader, deadline);
    let caps = &init["result"]["capabilities"];
    assert!(caps.get("tools").is_some(), "{init}");
    assert!(caps.get("resources").is_some(), "{init}");
    assert!(caps.get("prompts").is_some(), "{init}");

    let tools = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        2,
        "tools/list",
        json!({}),
    );
    let names = tool_names(&tools);
    assert!(names.contains(&"list_tasks".to_owned()), "{names:?}");
    assert!(names.contains(&"create_task".to_owned()), "{names:?}");
    assert!(!names.contains(&"create_backup".to_owned()), "{names:?}");
    assert_no_operator_tools(&names);

    let create_task = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["name"] == "create_task")
        .unwrap();
    assert_eq!(
        create_task["inputSchema"]["examples"][0]["recurrence_rule"],
        "every 2 weeks"
    );
    assert!(create_task.get("outputSchema").is_some());
    assert_eq!(create_task["annotations"]["openWorldHint"], false);
    assert_eq!(create_task["annotations"]["readOnlyHint"], false);
    let replan = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["name"] == "replan_time_blocks")
        .unwrap();
    assert_eq!(replan["annotations"]["destructiveHint"], true);
    assert_eq!(
        replan["inputSchema"]["properties"]["confirm"]["const"],
        "delete"
    );
    assert_eq!(
        replan["inputSchema"]["allOf"][0]["if"]["properties"]["action"]["const"],
        "delete"
    );
    let reminder = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["name"] == "reschedule_reminder")
        .unwrap();
    let description = reminder["description"].as_str().unwrap();
    assert!(description.contains("Set a reminder") && description.contains("due date"));
    assert!(description.contains("first reminder"));
    assert_eq!(
        reminder["inputSchema"]["examples"][0]["remind_at"],
        "2030-01-16T10:00:00Z"
    );

    let call = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        3,
        "tools/call",
        json!({
            "name": "create_task",
            "arguments": {"title": "Wave 3 MCP task"}
        }),
    );
    assert_eq!(call["result"]["isError"], false, "{call}");
    assert!(call["result"]["structuredContent"].is_object());
    let task_id = extract_task_id(&call);

    let unknown = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        4,
        "tools/call",
        json!({
            "name": "rotate_token",
            "arguments": {"write_token": "/tmp/x", "confirm": "rotate-token"}
        }),
    );
    assert!(unknown.get("error").is_some(), "{unknown}");
    assert_eq!(unknown["error"]["code"], -32602);

    let resources = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        5,
        "resources/list",
        json!({}),
    );
    let uris: Vec<_> = resources["result"]["resources"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|resource| resource["uri"].as_str().map(str::to_owned))
        .collect();
    for expected in [
        "junban://profile",
        "junban://sync",
        "junban://today",
        "junban://projects",
        "junban://tags",
        "junban://settings",
    ] {
        assert!(uris.iter().any(|uri| uri == expected), "{uris:?}");
    }
    assert!(!uris.iter().any(|uri| uri == "junban://status"));

    let templates = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        6,
        "resources/templates/list",
        json!({}),
    );
    let template_uris: Vec<_> = templates["result"]["resourceTemplates"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|item| item["uriTemplate"].as_str().map(str::to_owned))
        .collect();
    assert!(
        template_uris
            .iter()
            .any(|uri| uri == "junban://tasks/{task_id}")
    );
    assert!(
        template_uris
            .iter()
            .any(|uri| uri == "junban://projects/{project_id}")
    );

    let read_profile = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        7,
        "resources/read",
        json!({"uri": "junban://profile"}),
    );
    assert!(
        read_profile["result"]["contents"].is_array(),
        "{read_profile}"
    );

    let read_task = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        8,
        "resources/read",
        json!({"uri": format!("junban://tasks/{task_id}")}),
    );
    assert!(read_task["result"]["contents"].is_array(), "{read_task}");

    let bad_uri = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        9,
        "resources/read",
        json!({"uri": "junban://profile?x=1"}),
    );
    assert!(bad_uri.get("error").is_some(), "{bad_uri}");

    let prompts = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        10,
        "prompts/list",
        json!({}),
    );
    let prompt_names: Vec<_> = prompts["result"]["prompts"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|prompt| prompt["name"].as_str().map(str::to_owned))
        .collect();
    for expected in ["plan-my-day", "triage-inbox", "weekly-review"] {
        assert!(prompt_names.iter().any(|name| name == expected));
    }

    let plan = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        11,
        "prompts/get",
        json!({
            "name": "plan-my-day",
            "arguments": {"date": "2030-01-15"}
        }),
    );
    assert!(plan["result"]["messages"].is_array(), "{plan}");
    let plan_text = plan["result"]["messages"][0]["content"]["text"]
        .as_str()
        .or_else(|| plan["result"]["messages"][0]["content"].as_str())
        .unwrap_or_default();
    assert!(
        plan_text.contains("2030-01-15") && plan_text.contains("day_tasks"),
        "selected date must appear in plan-my-day backing context: {plan_text}"
    );

    let bad_prompt_args = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        12,
        "prompts/get",
        json!({
            "name": "plan-my-day",
            "arguments": {"nope": "1"}
        }),
    );
    assert!(bad_prompt_args.get("error").is_some(), "{bad_prompt_args}");

    let impossible_date = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        13,
        "prompts/get",
        json!({
            "name": "plan-my-day",
            "arguments": {"date": "2030-02-31"}
        }),
    );
    assert!(
        impossible_date.get("error").is_some(),
        "invalid calendar date must reject: {impossible_date}"
    );

    let weekly = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        14,
        "prompts/get",
        json!({
            "name": "weekly-review",
            "arguments": {"date": "2030-01-15"}
        }),
    );
    assert!(weekly["result"]["messages"].is_array(), "{weekly}");
    let weekly_text = weekly["result"]["messages"][0]["content"]["text"]
        .as_str()
        .or_else(|| weekly["result"]["messages"][0]["content"].as_str())
        .unwrap_or_default();
    assert!(
        weekly_text.contains("week_start") && weekly_text.contains("week_end"),
        "weekly-review context must include planning week bounds: {weekly_text}"
    );

    let invalid = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        15,
        "tools/call",
        json!({"name": "create_task", "arguments": {
            "title": "Impossible date", "due_date": "2030-02-30"
        }}),
    );
    let error = tool_error(&invalid);
    assert_eq!(error["error"]["code"], "invalid_json");
    assert_eq!(error["error"]["retryable"], false);
    assert!(Uuid::parse_str(error["error"]["request_id"].as_str().unwrap()).is_ok());

    drop(stdin);
    let status = child.wait().expect("wait");
    assert!(status.success(), "mcp exit {status}");
    assert_lock_acquirable(&profile);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn project_resource_matches_uuid_and_keeps_the_requested_uri() {
    let root = unique_temp("project-resource");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    initialize(&mut stdin, &mut reader, deadline);
    let mut request =
        |id, method, params| rpc(&mut stdin, &mut reader, deadline, id, method, params);
    let created = request(
        2,
        "tools/call",
        json!({"name":"create_project","arguments":{"name":"Launch","color":"#2D6A4F"}}),
    );
    let id = created["result"]["structuredContent"]["event"]["snapshot"]["project"]["id"]
        .as_str()
        .unwrap();
    let section = request(
        3,
        "tools/call",
        json!({"name":"create_section","arguments":{"project_id":id,"name":"Ready"}}),
    );
    assert_eq!(section["result"]["isError"], false, "{section}");
    let upper = id.to_ascii_uppercase();
    // A compact spelling differs even if the generated UUID contains only digits.
    let spellings = [id.to_owned(), upper.clone(), upper.replace('-', "")];
    let responses = spellings
        .iter()
        .enumerate()
        .map(|(index, spelling)| {
            let uri = format!("junban://projects/{spelling}");
            let response = request(4 + index as u64, "resources/read", json!({"uri":uri}));
            (uri, response)
        })
        .collect::<Vec<_>>();
    drop(stdin);
    assert!(child.wait().unwrap().success());
    assert_lock_acquirable(&profile);
    fs::remove_dir_all(root).unwrap();

    for (uri, response) in responses {
        let content = &response["result"]["contents"][0];
        assert_eq!(content["uri"], uri, "{response}");
        let data: Value = serde_json::from_str(content["text"].as_str().unwrap()).unwrap();
        assert_eq!(data["project"]["id"], id);
        assert_eq!(data["sections"].as_array().unwrap().len(), 1);
        assert_eq!(data["sections"][0]["project_id"], id);
        assert_eq!(data["sections"][0]["name"], "Ready");
    }
}

#[test]
fn read_only_and_write_only_credentials_filter_tools_and_prompts() {
    let root = unique_temp("scopes");
    let profile = root.join("profile");
    write_operator_token(&profile);

    let read_token_path = root.join("read.token");
    let write_token_path = root.join("write.token");
    // Mint both credentials under one owner. Repeated owner churn is not part of
    // this scope-filter contract and can introduce an unrelated lock race under
    // a heavily parallel workspace test run.
    runtime().block_on(async {
        let owner = LocalApiOwner::start(profile.clone())
            .await
            .expect("start owner for credential create");
        let base_url = owner.base_url();
        let _read_id =
            create_scoped_credential_at(&base_url, &profile, &["read"], &read_token_path).await;
        let _write_id =
            create_scoped_credential_at(&base_url, &profile, &["write"], &write_token_path).await;
        owner.shutdown().await;
    });

    let (mut holder_child, holder_stdin, holder_reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    // Initialize holder so the temporary owner stays warm.
    let mut holder_stdin = holder_stdin;
    let mut holder_reader = holder_reader;
    let _ = initialize(&mut holder_stdin, &mut holder_reader, deadline);
    drain_stdout(holder_reader);
    let base_url = wait_for_runtime(&profile);

    let (mut read_child, mut read_stdin, mut read_reader) =
        spawn_mcp_explicit(&profile, &base_url, &read_token_path, None);
    let _ = initialize(&mut read_stdin, &mut read_reader, deadline);
    let read_tools = rpc(
        &mut read_stdin,
        &mut read_reader,
        deadline,
        2,
        "tools/list",
        json!({}),
    );
    let read_names = tool_names(&read_tools);
    assert!(
        read_names.contains(&"list_tasks".to_owned()),
        "{read_names:?}"
    );
    assert!(
        !read_names.contains(&"create_task".to_owned()),
        "{read_names:?}"
    );
    assert!(
        !read_names.contains(&"create_backup".to_owned()),
        "{read_names:?}"
    );
    assert_no_operator_tools(&read_names);
    let read_prompts = rpc(
        &mut read_stdin,
        &mut read_reader,
        deadline,
        3,
        "prompts/list",
        json!({}),
    );
    let read_prompt_names: Vec<_> = read_prompts["result"]["prompts"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|prompt| prompt["name"].as_str().map(str::to_owned))
        .collect();
    assert!(read_prompt_names.contains(&"plan-my-day".to_owned()));
    assert!(read_prompt_names.contains(&"triage-inbox".to_owned()));
    assert!(read_prompt_names.contains(&"weekly-review".to_owned()));

    let (mut write_child, mut write_stdin, mut write_reader) =
        spawn_mcp_explicit(&profile, &base_url, &write_token_path, None);
    let _ = initialize(&mut write_stdin, &mut write_reader, deadline);
    let write_tools = rpc(
        &mut write_stdin,
        &mut write_reader,
        deadline,
        2,
        "tools/list",
        json!({}),
    );
    let write_names = tool_names(&write_tools);
    assert!(
        write_names.contains(&"create_task".to_owned()),
        "{write_names:?}"
    );
    assert!(
        !write_names.contains(&"list_tasks".to_owned()),
        "{write_names:?}"
    );
    assert!(
        !write_names.contains(&"create_backup".to_owned()),
        "{write_names:?}"
    );
    assert_no_operator_tools(&write_names);
    let write_resources = rpc(
        &mut write_stdin,
        &mut write_reader,
        deadline,
        3,
        "resources/list",
        json!({}),
    );
    assert_eq!(
        write_resources["result"]["resources"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    let write_prompts = rpc(
        &mut write_stdin,
        &mut write_reader,
        deadline,
        4,
        "prompts/list",
        json!({}),
    );
    assert_eq!(
        write_prompts["result"]["prompts"].as_array().unwrap().len(),
        0
    );

    // Data-only credential: export/backup tools, no read/write tools/resources/prompts.
    let data_token_path = root.join("data.token");
    let _data_id =
        create_scoped_credential_on_url(&base_url, &profile, &["data"], &data_token_path);
    let export_dir = private_export_dir(&root);
    let (mut data_child, mut data_stdin, mut data_reader) =
        spawn_mcp_explicit(&profile, &base_url, &data_token_path, Some(&export_dir));
    let _ = initialize(&mut data_stdin, &mut data_reader, deadline);
    let data_tools = rpc(
        &mut data_stdin,
        &mut data_reader,
        deadline,
        2,
        "tools/list",
        json!({}),
    );
    let data_names = tool_names(&data_tools);
    assert!(
        data_names.contains(&"export_tasks".to_owned()),
        "{data_names:?}"
    );
    assert!(
        data_names.contains(&"create_backup".to_owned()),
        "{data_names:?}"
    );
    assert!(
        !data_names.contains(&"list_tasks".to_owned()),
        "{data_names:?}"
    );
    assert!(
        !data_names.contains(&"create_task".to_owned()),
        "{data_names:?}"
    );
    assert_no_operator_tools(&data_names);
    let data_resources = rpc(
        &mut data_stdin,
        &mut data_reader,
        deadline,
        3,
        "resources/list",
        json!({}),
    );
    assert_eq!(
        data_resources["result"]["resources"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    let data_prompts = rpc(
        &mut data_stdin,
        &mut data_reader,
        deadline,
        4,
        "prompts/list",
        json!({}),
    );
    assert_eq!(
        data_prompts["result"]["prompts"].as_array().unwrap().len(),
        0
    );

    drop(read_stdin);
    drop(write_stdin);
    drop(data_stdin);
    drop(holder_stdin);
    let _ = read_child.wait();
    let _ = write_child.wait();
    let _ = data_child.wait();
    let _ = holder_child.kill();
    let _ = holder_child.wait();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn staged_backup_emits_start_and_completion_progress() {
    let root = unique_temp("progress");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let export_dir = private_export_dir(&root);
    let backup_path = export_dir.join("profile.junban-backup");
    let (mut child, mut stdin, mut reader) =
        spawn_mcp_local_with_exports(&profile, Some(&export_dir));
    let deadline = Instant::now() + Duration::from_secs(45);
    let _ = initialize(&mut stdin, &mut reader, deadline);

    write_rpc(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 40,
            "method": "tools/call",
            "params": {
                "name": "create_backup",
                "arguments": {
                    "output_path": "profile.junban-backup"
                },
                "_meta": {"progressToken": "backup-progress"}
            }
        }),
    );

    let mut saw_start = false;
    let mut saw_complete = false;
    let mut saw_result = false;
    while Instant::now() < deadline && !(saw_result && saw_start && saw_complete) {
        let frame = read_rpc_line(&mut reader, deadline);
        if frame.get("id") == Some(&json!(40)) {
            assert_eq!(frame["result"]["isError"], false, "{frame}");
            assert!(frame["result"]["structuredContent"].is_object());
            saw_result = true;
            continue;
        }
        if frame.get("method") == Some(&json!("notifications/progress")) {
            let params = &frame["params"];
            assert_eq!(params["progressToken"], "backup-progress");
            let progress = params["progress"].as_f64().unwrap_or(-1.0);
            if (progress - 0.0).abs() < f64::EPSILON {
                saw_start = true;
            }
            if (progress - 1.0).abs() < f64::EPSILON {
                saw_complete = true;
            }
        }
    }
    assert!(saw_start, "missing start progress notification");
    assert!(saw_complete, "missing completion progress notification");
    assert!(saw_result, "missing create_backup result");
    assert!(backup_path.exists(), "backup artifact missing");

    drop(stdin);
    let status = child.wait().expect("wait");
    assert!(status.success(), "mcp exit {status}");
    fs::remove_dir_all(root).unwrap();
}

/// P5-API-015: invalid staged tools must not emit start progress after local validation fails.
#[test]
fn invalid_staged_tools_emit_zero_progress_frames() {
    let root = unique_temp("progress-invalid");
    let profile = root.join("profile");
    write_operator_token(&profile);

    let export_dir = private_export_dir(&root);
    let (mut child, mut stdin, mut reader) =
        spawn_mcp_local_with_exports(&profile, Some(&export_dir));
    let deadline = Instant::now() + Duration::from_secs(45);
    let _ = initialize(&mut stdin, &mut reader, deadline);

    write_rpc(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 41,
            "method": "tools/call",
            "params": {
                "name": "create_backup",
                "arguments": {},
                "_meta": {"progressToken": "backup-invalid"}
            }
        }),
    );
    write_rpc(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 42,
            "method": "tools/call",
            "params": {
                "name": "export_tasks",
                "arguments": {"format": "json"},
                "_meta": {"progressToken": "export-invalid"}
            }
        }),
    );

    let mut saw_backup = false;
    let mut saw_export = false;
    let mut progress_frames = 0usize;
    while Instant::now() < deadline && !(saw_backup && saw_export) {
        let frame = read_rpc_line(&mut reader, deadline);
        if frame.get("method") == Some(&json!("notifications/progress")) {
            progress_frames += 1;
            continue;
        }
        if frame.get("id") == Some(&json!(41)) {
            assert_eq!(tool_error(&frame)["error"]["code"], "missing_input_field");
            saw_backup = true;
            continue;
        }
        if frame.get("id") == Some(&json!(42)) {
            assert_eq!(tool_error(&frame)["error"]["code"], "missing_input_field");
            saw_export = true;
        }
    }
    assert!(saw_backup, "missing invalid create_backup result");
    assert!(saw_export, "missing invalid export_tasks result");
    assert_eq!(
        progress_frames, 0,
        "invalid staged tools must emit zero progress frames"
    );

    drop(stdin);
    let status = child.wait().expect("wait");
    assert!(status.success(), "mcp exit {status}");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn revocation_fail_closes_live_session() {
    let root = unique_temp("revoke");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let token_path = root.join("agent.token");
    let credential_id = create_scoped_credential(&profile, &["read", "write"], &token_path);

    let (mut holder_child, mut holder_stdin, mut holder_reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    let _ = initialize(&mut holder_stdin, &mut holder_reader, deadline);
    drain_stdout(holder_reader);
    let base_url = wait_for_runtime(&profile);

    let (mut child, mut stdin, mut reader) =
        spawn_mcp_explicit(&profile, &base_url, &token_path, None);
    let _ = initialize(&mut stdin, &mut reader, deadline);
    let listed = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        2,
        "tools/list",
        json!({}),
    );
    assert!(!tool_names(&listed).is_empty());

    revoke_credential(&profile, &base_url, &credential_id);

    let after = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        3,
        "tools/list",
        json!({}),
    );
    let failed = after.get("error").is_some()
        || after["result"]["tools"]
            .as_array()
            .map(|tools| tools.is_empty())
            .unwrap_or(true);
    assert!(failed, "expected fail-closed list after revoke: {after}");

    let call = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        4,
        "tools/call",
        json!({"name": "list_tasks", "arguments": {}}),
    );
    let error = tool_error(&call);
    assert_eq!(error["error"]["code"], "authentication_required");
    assert_eq!(error["error"]["retryable"], false);
    assert!(Uuid::parse_str(error["error"]["request_id"].as_str().unwrap()).is_ok());
    let guessed = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        5,
        "tools/call",
        json!({"name": "rotate_token", "arguments": {}}),
    );
    let nonexistent = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        6,
        "tools/call",
        json!({"name": "not_a_junban_tool", "arguments": {}}),
    );
    assert_eq!(guessed["error"], nonexistent["error"]);
    assert_eq!(guessed["error"]["code"], -32602);

    drop(stdin);
    drop(holder_stdin);
    let _ = child.wait();
    let _ = holder_child.kill();
    let _ = holder_child.wait();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn host_export_directory_confines_staged_outputs() {
    let root = unique_temp("export-root");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let outside = root.join("untouched.json");
    fs::write(&outside, b"outside").unwrap();

    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    initialize(&mut stdin, &mut reader, deadline);
    let disabled = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        2,
        "tools/call",
        json!({"name": "export_tasks", "arguments": {"format": "json", "output_path": "tasks.json"}}),
    );
    assert_eq!(disabled["error"]["code"], -32602);
    drop(stdin);
    assert!(child.wait().unwrap().success());

    let directory = private_export_dir(&root);
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, directory.join("linked.json")).unwrap();
    let (mut child, mut stdin, mut reader) =
        spawn_mcp_local_with_exports(&profile, Some(&directory));
    initialize(&mut stdin, &mut reader, deadline);
    for (id, arguments, code) in [
        (
            2,
            json!({"format":"json","output_path": outside, "overwrite":true}),
            "invalid_output_filename",
        ),
        (
            3,
            json!({"format":"json","output_path":"../untouched.json","overwrite":true}),
            "invalid_output_filename",
        ),
        (
            4,
            json!({"format":"json","output_path":"tasks.json","export_dir":root}),
            "unexpected_input_field",
        ),
        #[cfg(unix)]
        (
            5,
            json!({"format":"json","output_path":"linked.json","overwrite":true}),
            "output_not_regular",
        ),
    ] {
        let response = rpc(
            &mut stdin,
            &mut reader,
            deadline,
            id,
            "tools/call",
            json!({"name":"export_tasks","arguments":arguments}),
        );
        assert_eq!(tool_error(&response)["error"]["code"], code);
    }
    #[cfg(unix)]
    {
        assert_eq!(
            fs::read_link(directory.join("linked.json")).unwrap(),
            outside
        );
        fs::remove_file(directory.join("linked.json")).unwrap();
    }
    assert!(
        fs::read_dir(&directory).unwrap().next().is_none(),
        "failed outputs left residue"
    );
    assert_eq!(fs::read(&outside).unwrap(), b"outside");

    fs::write(directory.join("tasks.json"), b"old export").unwrap();
    let success = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        6,
        "tools/call",
        json!({"name":"export_tasks","arguments":{"format":"json","output_path":"tasks.json","overwrite":true}}),
    );
    assert_eq!(success["result"]["isError"], false, "{success}");
    assert_eq!(
        success["result"]["structuredContent"]["output_path"],
        "tasks.json"
    );
    let bytes = fs::read(directory.join("tasks.json")).unwrap();
    assert!(serde_json::from_slice::<Value>(&bytes).is_ok());
    assert_eq!(
        success["result"]["structuredContent"]["bytes_written"],
        bytes.len()
    );
    assert_eq!(
        fs::read_dir(&directory).unwrap().count(),
        1,
        "temporary download remained"
    );

    #[cfg(unix)]
    {
        // A host rename must not retarget subsequent writes to the reused path.
        let held = root.join("held-exports");
        fs::rename(&directory, &held).unwrap();
        fs::create_dir(&directory).unwrap();
        let published = rpc(
            &mut stdin,
            &mut reader,
            deadline,
            7,
            "tools/call",
            json!({"name": "create_backup", "arguments": {"output_path": "held.junban-backup"}}),
        );
        assert_eq!(published["result"]["isError"], false, "{published}");
        assert!(held.join("held.junban-backup").is_file());
        assert!(fs::read_dir(&directory).unwrap().next().is_none());
        assert_eq!(fs::read_dir(&held).unwrap().count(), 2);
    }
    drop(stdin);
    assert!(child.wait().unwrap().success());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn without_allow_writes_the_operator_session_only_reads() {
    let root = unique_temp("reads-only");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let (mut child, mut stdin, mut reader) = spawn_mcp_without_writes(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    initialize(&mut stdin, &mut reader, deadline);

    let tools = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        2,
        "tools/list",
        json!({}),
    );
    let names = tool_names(&tools);
    assert!(names.contains(&"list_tasks".to_owned()), "{names:?}");
    for name in &names {
        let tool = junban_cli::catalog().get(name).expect("catalog tool");
        assert_eq!(tool.access, junban_cli::ToolAccess::Read, "{name}");
    }

    // Text the assistant read may name a hidden tool. It gets the same answer
    // as for a tool that never existed, and nothing changes.
    let refused = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        3,
        "tools/call",
        json!({"name":"create_task","arguments":{"title":"Injected"}}),
    );
    assert_eq!(refused["error"]["message"], "unknown tool", "{refused}");
    let listed = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        4,
        "tools/call",
        json!({"name":"list_tasks","arguments":{}}),
    );
    assert_eq!(
        listed["result"]["structuredContent"]["tasks"],
        json!([]),
        "{listed}"
    );

    drop(stdin);
    assert!(child.wait().unwrap().success());
    fs::remove_dir_all(root).unwrap();
}

/// Call a tool, answer the question the server sends for the person, and return
/// that question's message with the tool result.
fn call_answering(
    stdin: &mut impl Write,
    reader: &mut impl BufRead,
    deadline: Instant,
    id: u64,
    params: Value,
    answer: Value,
) -> (String, Value) {
    write_rpc(
        stdin,
        &json!({"jsonrpc": "2.0", "id": id, "method": "tools/call", "params": params}),
    );
    let question = read_rpc_line(reader, deadline);
    assert_eq!(question["method"], "elicitation/create", "{question}");
    assert_eq!(
        question["params"]["requestedSchema"]["required"],
        json!(["allow"])
    );
    let message = question["params"]["message"].as_str().unwrap().to_owned();
    write_rpc(
        stdin,
        &json!({"jsonrpc": "2.0", "id": question["id"], "result": answer}),
    );
    let response = read_rpc_line(reader, deadline);
    assert_eq!(response["id"], id, "{response}");
    (message, response)
}

/// Call `delete_task` with the right confirm word and answer for the person.
fn delete_task_answering(
    stdin: &mut impl Write,
    reader: &mut impl BufRead,
    deadline: Instant,
    id: u64,
    task_id: &str,
    answer: Value,
) -> Value {
    let params = json!({"name":"delete_task","arguments":{"task_id":task_id,"confirm":"delete"}});
    let (message, response) = call_answering(stdin, reader, deadline, id, params, answer);
    assert!(
        message.contains("delete_task") && message.contains(task_id),
        "{message}"
    );
    response
}

#[test]
fn guarded_tool_waits_for_the_person_when_the_client_can_ask() {
    let root = unique_temp("ask-person");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    initialize_with(
        &mut stdin,
        &mut reader,
        deadline,
        json!({"elicitation": {}}),
    );
    let created = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        2,
        "tools/call",
        json!({"name":"create_task","arguments":{"title":"Keep me"}}),
    );
    let task_id = extract_task_id(&created);

    // The model's confirm word is not the person's consent.
    for (id, answer) in [
        (3, json!({"action": "decline"})),
        (4, json!({"action": "cancel"})),
        (5, json!({"action": "accept", "content": {"allow": false}})),
    ] {
        let declined =
            delete_task_answering(&mut stdin, &mut reader, deadline, id, &task_id, answer);
        assert_eq!(
            tool_error(&declined)["error"]["code"],
            "confirmation_declined"
        );
    }
    let kept = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        6,
        "tools/call",
        json!({"name":"list_tasks","arguments":{}}),
    );
    assert_eq!(
        kept["result"]["structuredContent"]["tasks"][0]["id"],
        task_id.as_str(),
        "{kept}"
    );

    let allowed = delete_task_answering(
        &mut stdin,
        &mut reader,
        deadline,
        7,
        &task_id,
        json!({"action": "accept", "content": {"allow": true}}),
    );
    assert_eq!(allowed["result"]["isError"], false, "{allowed}");

    drop(stdin);
    assert!(child.wait().unwrap().success());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn guarded_tool_asks_through_a_repeated_call_on_the_stateless_protocol() {
    let root = unique_temp("ask-person-stateless");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    let mut request = |id, mut params: Value| {
        params["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {"name": "junban-test", "version": "1"},
            "io.modelcontextprotocol/clientCapabilities": {"elicitation": {}}
        });
        rpc(&mut stdin, &mut reader, deadline, id, "tools/call", params)
    };
    let created = request(
        1,
        json!({"name":"create_task","arguments":{"title":"Keep me"}}),
    );
    let task_id = extract_task_id(&created);
    let delete = json!({"name":"delete_task","arguments":{"task_id":task_id,"confirm":"delete"}});

    let asked = request(2, delete.clone());
    assert_eq!(asked["result"]["resultType"], "input_required", "{asked}");
    let question = &asked["result"]["inputRequests"]["confirm"];
    assert_eq!(question["method"], "elicitation/create", "{asked}");
    assert_eq!(
        question["params"]["requestedSchema"]["required"],
        json!(["allow"])
    );

    let mut declined = delete.clone();
    declined["inputResponses"] = json!({"confirm": {"action": "decline"}});
    let declined = request(3, declined);
    assert_eq!(
        tool_error(&declined)["error"]["code"],
        "confirmation_declined"
    );

    let mut allowed = delete;
    allowed["inputResponses"] =
        json!({"confirm": {"action": "accept", "content": {"allow": true}}});
    let allowed = request(4, allowed);
    assert_eq!(allowed["result"]["isError"], false, "{allowed}");

    drop(stdin);
    assert!(child.wait().unwrap().success());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn undo_waits_for_the_person_because_it_can_delete() {
    let root = unique_temp("ask-person-undo");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    initialize_with(
        &mut stdin,
        &mut reader,
        deadline,
        json!({"elicitation": {}}),
    );
    let created = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        2,
        "tools/call",
        json!({"name":"create_task","arguments":{"title":"Keep me"}}),
    );
    let task_id = extract_task_id(&created);
    let operation_id = created["result"]["structuredContent"]["event"]["operation_id"]
        .as_str()
        .unwrap();
    // Undoing the creation would delete the task, and the tool takes no confirm word.
    let undo = json!({"name":"undo_operation","arguments":{"source_operation_id":operation_id}});

    let (message, declined) = call_answering(
        &mut stdin,
        &mut reader,
        deadline,
        3,
        undo.clone(),
        json!({"action": "decline"}),
    );
    assert!(
        message.contains("undo_operation") && message.contains(operation_id),
        "{message}"
    );
    assert_eq!(
        tool_error(&declined)["error"]["code"],
        "confirmation_declined"
    );
    let list = json!({"name":"list_tasks","arguments":{}});
    let kept = rpc(
        &mut stdin,
        &mut reader,
        deadline,
        4,
        "tools/call",
        list.clone(),
    );
    assert_eq!(
        kept["result"]["structuredContent"]["tasks"][0]["id"],
        task_id.as_str(),
        "{kept}"
    );

    let (_, allowed) = call_answering(
        &mut stdin,
        &mut reader,
        deadline,
        5,
        undo,
        json!({"action": "accept", "content": {"allow": true}}),
    );
    assert_eq!(allowed["result"]["isError"], false, "{allowed}");
    let gone = rpc(&mut stdin, &mut reader, deadline, 6, "tools/call", list);
    assert_eq!(
        gone["result"]["structuredContent"]["tasks"],
        json!([]),
        "{gone}"
    );

    drop(stdin);
    assert!(child.wait().unwrap().success());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn bulk_delete_question_counts_and_shows_every_task() {
    let root = unique_temp("ask-person-bulk");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    initialize_with(
        &mut stdin,
        &mut reader,
        deadline,
        json!({"elicitation": {}}),
    );
    let task_ids: Vec<String> = (0..40)
        .map(|task| format!("018f0000-0000-7000-8000-{task:012x}"))
        .collect();

    let (message, declined) = call_answering(
        &mut stdin,
        &mut reader,
        deadline,
        2,
        json!({"name":"bulk_tasks","arguments":{
            "task_ids": task_ids, "action": {"type": "delete"}, "confirm": "delete"
        }}),
        json!({"action": "decline"}),
    );
    // The answer covers all forty, so the person sees the total and each one.
    assert!(message.contains("task_ids: 40 listed"), "{message}");
    for task_id in &task_ids {
        assert!(
            message.contains(task_id),
            "{task_id} missing from {message}"
        );
    }
    assert_eq!(
        tool_error(&declined)["error"]["code"],
        "confirmation_declined"
    );

    drop(stdin);
    assert!(child.wait().unwrap().success());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_client_that_cannot_show_a_form_keeps_the_confirm_word_alone() {
    // No elicitation at all, and URL elicitation only: neither can show the question.
    for capabilities in [json!({}), json!({"elicitation": {"url": {}}})] {
        let root = unique_temp("cannot-ask");
        let profile = root.join("profile");
        write_operator_token(&profile);
        let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
        let deadline = Instant::now() + Duration::from_secs(45);
        initialize_with(&mut stdin, &mut reader, deadline, capabilities);
        let created = rpc(
            &mut stdin,
            &mut reader,
            deadline,
            2,
            "tools/call",
            json!({"name":"create_task","arguments":{"title":"Delete me"}}),
        );
        let task_id = extract_task_id(&created);

        // `rpc` takes the next frame as the answer, so a question would fail here.
        let deleted = rpc(
            &mut stdin,
            &mut reader,
            deadline,
            3,
            "tools/call",
            json!({"name":"delete_task","arguments":{"task_id":task_id,"confirm":"delete"}}),
        );
        assert_eq!(deleted["result"]["isError"], false, "{deleted}");

        drop(stdin);
        assert!(child.wait().unwrap().success());
        fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn modern_discovery_and_first_reminder_preserve_due_date() {
    let root = unique_temp("modern-reminder");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(45);
    let mut request = |id, method, mut params: Value| {
        params["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {"name": "junban-test", "version": "1"},
            "io.modelcontextprotocol/clientCapabilities": {}
        });
        rpc(&mut stdin, &mut reader, deadline, id, method, params)
    };
    let discover = request(1, "server/discover", json!({}));
    let result = &discover["result"];
    assert!(
        result["supportedVersions"]
            .as_array()
            .unwrap()
            .contains(&json!("2026-07-28"))
    );
    assert_eq!(
        result["_meta"]["io.modelcontextprotocol/serverInfo"]["name"],
        "junban-mcp"
    );
    for (index, (method, field)) in [
        ("tools/list", "tools"),
        ("resources/list", "resources"),
        ("resources/templates/list", "resourceTemplates"),
        ("prompts/list", "prompts"),
    ]
    .into_iter()
    .enumerate()
    {
        let response = request(index as u64 + 2, method, json!({}));
        let result = &response["result"];
        assert!(result[field].is_array(), "{response}");
        assert_eq!(result["resultType"], "complete");
        assert_eq!(result["cacheScope"], "private");
        assert_eq!(result["ttlMs"], 0);
    }
    let due_date = "2031-02-04";
    let remind_at = "2031-02-03T10:00:00Z";
    let created = request(
        6,
        "tools/call",
        json!({"name":"create_task","arguments":{"title":"First reminder","due_date":due_date}}),
    );
    let id = extract_task_id(&created);
    let first = request(
        7,
        "tools/call",
        json!({"name":"list_task_reminders","arguments":{"task_id":id}}),
    );
    assert_eq!(first["result"]["structuredContent"]["reminders"], json!([]));
    let set = request(
        8,
        "tools/call",
        json!({"name":"reschedule_reminder","arguments":{"task_id":id,"remind_at":remind_at}}),
    );
    assert_eq!(set["result"]["isError"], false, "{set}");
    let scheduled = request(
        9,
        "tools/call",
        json!({"name":"list_task_reminders","arguments":{"task_id":id}}),
    );
    let reminders = &scheduled["result"]["structuredContent"]["reminders"];
    assert_eq!(reminders.as_array().unwrap().len(), 1);
    assert_eq!(reminders[0]["remind_at"], remind_at);
    assert_eq!(reminders[0]["state"], "pending");
    let task = request(
        10,
        "resources/read",
        json!({"uri":format!("junban://tasks/{id}")}),
    );
    let body: Value =
        serde_json::from_str(task["result"]["contents"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(body["due_date"], due_date);
    let invalid = request(
        11,
        "tools/call",
        json!({"name":"create_task","arguments":{"title":"Bad date","due_date":"2030-02-30"}}),
    );
    assert_eq!(tool_error(&invalid)["error"]["code"], "invalid_json");
    drop(stdin);
    assert!(child.wait().unwrap().success());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn blank_title_and_self_relation_report_validation_fields() {
    let root = unique_temp("validation-fields");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(30);
    initialize(&mut stdin, &mut reader, deadline);
    let mut call = |n, name: &str, arguments| {
        rpc(
            &mut stdin,
            &mut reader,
            deadline,
            n,
            "tools/call",
            json!({"name": name, "arguments": arguments}),
        )
    };
    let blank = tool_error(&call(2, "create_task", json!({"title":"   "})));
    assert_eq!(blank["error"]["code"], "validation_error");
    assert_eq!(
        blank["error"]["details"],
        json!({"title":"must not be empty"})
    );
    let task = extract_task_id(&call(3, "create_task", json!({"title":"Task"})));
    let relation = tool_error(&call(
        4,
        "add_relation",
        json!({"task_id":task,"to_task_id":task,"kind":"blocks"}),
    ));
    assert_eq!(relation["error"]["code"], "validation_error");
    assert_eq!(
        relation["error"]["details"],
        json!({"task_relation":"a task cannot block itself"})
    );
    drop(stdin);
    assert!(child.wait().unwrap().success());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn cancellation_keeps_stdout_protocol_only() {
    let root = unique_temp("cancel");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let (mut child, mut stdin, mut reader) = spawn_mcp_local(&profile);
    let deadline = Instant::now() + Duration::from_secs(30);
    let _ = initialize(&mut stdin, &mut reader, deadline);

    write_rpc(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": "list_tasks",
                "arguments": {},
                "_meta": {"progressToken": "cancel-test"}
            }
        }),
    );
    write_rpc(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "method": "notifications/cancelled",
            "params": {"requestId": 99, "reason": "test"}
        }),
    );

    // Follow with a fresh request so we can bound the wait without blocking forever
    // if the cancelled call suppresses its response.
    write_rpc(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 100,
            "method": "tools/list",
            "params": {}
        }),
    );

    let mut saw_list = false;
    let drain_deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < drain_deadline && !saw_list {
        let value = read_rpc_line(&mut reader, drain_deadline);
        assert_eq!(value["jsonrpc"], "2.0");
        assert!(!value.to_string().contains(&"77".repeat(32)));
        assert!(!value.to_string().contains("Bearer "));
        if value["id"] == 100 {
            saw_list = true;
            assert!(
                value.get("result").is_some() || value.get("error").is_some(),
                "{value}"
            );
        }
    }
    assert!(saw_list, "expected tools/list response after cancellation");

    drop(stdin);
    let status = child.wait().expect("wait");
    assert!(status.success(), "mcp exit {status}");
    assert_lock_acquirable(&profile);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn sigterm_releases_owner_lock() {
    let root = unique_temp("sigterm");
    let profile = root.join("profile");
    write_operator_token(&profile);

    let mut child = Command::new(env!("CARGO_BIN_EXE_junban-mcp"))
        .args(["--data-dir", profile.to_str().unwrap()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let stdin = child.stdin.take().unwrap();
    let _ = wait_for_runtime(&profile);

    let pid = child.id();
    let status = Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .unwrap();
    assert!(status.success());
    drop(stdin);
    let _ = child.wait();

    let reopen_deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if try_lock_once(&profile) {
            break;
        }
        assert!(
            Instant::now() < reopen_deadline,
            "lock not released after SIGTERM"
        );
        std::thread::sleep(Duration::from_millis(25));
    }
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn abrupt_kill_releases_owner_lock() {
    let root = unique_temp("kill");
    let profile = root.join("profile");
    write_operator_token(&profile);

    let mut child = Command::new(env!("CARGO_BIN_EXE_junban-mcp"))
        .args(["--data-dir", profile.to_str().unwrap()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let stdin = child.stdin.take().unwrap();
    let _ = wait_for_runtime(&profile);

    let pid = child.id();
    let kill_status = Command::new("kill")
        .args(["-9", &pid.to_string()])
        .status()
        .unwrap();
    assert!(kill_status.success());
    drop(stdin);
    let _ = child.wait();

    let reopen_deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if try_lock_once(&profile) {
            break;
        }
        assert!(
            Instant::now() < reopen_deadline,
            "lock not released after kill"
        );
        std::thread::sleep(Duration::from_millis(25));
    }
    fs::remove_dir_all(root).unwrap();
}

fn assert_lock_acquirable(profile: &Path) {
    #[cfg(unix)]
    {
        assert!(try_lock_once(profile), "lock should be free");
    }
    #[cfg(not(unix))]
    {
        assert!(
            !profile.join("runtime.json").exists(),
            "runtime metadata must be removed on EOF"
        );
    }
}

#[cfg(unix)]
fn try_lock_once(profile: &Path) -> bool {
    use fs4::FileExt;
    use std::fs::OpenOptions;
    use std::os::unix::fs::OpenOptionsExt;
    let lock_path = profile.join(LOCK_FILE);
    let Ok(file) = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(&lock_path)
    else {
        return false;
    };
    match FileExt::try_lock(&file) {
        Ok(()) => {
            let _ = FileExt::unlock(&file);
            true
        }
        Err(_) => false,
    }
}

//! MCP stdio initialize/list/call/resource/EOF framing tests.

use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use junban_mcp::{STATUS_RESOURCE_URI, STATUS_TOOL_NAME};
use serde_json::{Value, json};

const TOKEN_FILE: &str = "access-token";
const LOCK_FILE: &str = "profile.lock";

fn unique_temp(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "junban-mcp-bin-{label}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

fn write_token(profile: &std::path::Path) {
    fs::create_dir_all(profile).unwrap();
    fs::write(profile.join(TOKEN_FILE), format!("{}\n", "77".repeat(32))).unwrap();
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

#[test]
fn initialize_list_call_resource_and_eof_release_lock() {
    let root = unique_temp("stdio");
    let profile = root.join("profile");
    write_token(&profile);

    let mut child = Command::new(env!("CARGO_BIN_EXE_junban-mcp"))
        .args(["--data-dir", profile.to_str().unwrap()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn junban-mcp");

    let mut stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    let mut reader = BufReader::new(stdout);
    let deadline = Instant::now() + Duration::from_secs(10);

    let init = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "junban-wave0-test", "version": "0.0.0"}
        }
    });
    writeln!(stdin, "{init}").unwrap();
    stdin.flush().unwrap();
    let init_response = read_rpc_line(&mut reader, deadline);
    assert_eq!(init_response["id"], 1);
    assert!(init_response.get("result").is_some(), "{init_response}");

    let initialized = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    writeln!(stdin, "{initialized}").unwrap();
    stdin.flush().unwrap();

    let list_tools = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/list",
        "params": {}
    });
    writeln!(stdin, "{list_tools}").unwrap();
    stdin.flush().unwrap();
    let tools = read_rpc_line(&mut reader, deadline);
    let tool_names: Vec<String> = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_owned())
        .collect();
    assert!(tool_names.iter().any(|name| name == STATUS_TOOL_NAME));

    let call = json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {"name": STATUS_TOOL_NAME, "arguments": {}}
    });
    writeln!(stdin, "{call}").unwrap();
    stdin.flush().unwrap();
    let call_response = read_rpc_line(&mut reader, deadline);
    assert_eq!(call_response["id"], 3);
    assert!(call_response["result"]["content"].is_array());

    let list_resources = json!({
        "jsonrpc": "2.0",
        "id": 4,
        "method": "resources/list",
        "params": {}
    });
    writeln!(stdin, "{list_resources}").unwrap();
    stdin.flush().unwrap();
    let resources = read_rpc_line(&mut reader, deadline);
    let uris: Vec<String> = resources["result"]["resources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|resource| resource["uri"].as_str().unwrap().to_owned())
        .collect();
    assert!(uris.iter().any(|uri| uri == STATUS_RESOURCE_URI));

    let read = json!({
        "jsonrpc": "2.0",
        "id": 5,
        "method": "resources/read",
        "params": {"uri": STATUS_RESOURCE_URI}
    });
    writeln!(stdin, "{read}").unwrap();
    stdin.flush().unwrap();
    let read_response = read_rpc_line(&mut reader, deadline);
    assert_eq!(read_response["id"], 5);
    assert!(read_response["result"]["contents"].is_array());

    // EOF on stdin must terminate the server and release the temporary owner.
    drop(stdin);
    let status = child.wait().expect("wait junban-mcp");
    assert!(status.success(), "mcp exit status {status}");

    // After EOF shutdown the exclusive lock file must be free for a new owner process.
    assert_lock_acquirable(&profile);
    fs::remove_dir_all(root).unwrap();
}

fn assert_lock_acquirable(profile: &std::path::Path) {
    use std::fs::OpenOptions;
    #[cfg(unix)]
    {
        use fs4::FileExt;
        use std::os::unix::fs::OpenOptionsExt;
        let lock_path = profile.join(LOCK_FILE);
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .mode(0o600)
            .open(&lock_path)
            .expect("open lock");
        FileExt::try_lock(&file).expect("lock released after MCP exit");
        let _ = FileExt::unlock(&file);
    }
    #[cfg(not(unix))]
    {
        let _ = profile;
        // Non-Unix process tests cover release via runtime metadata removal.
        assert!(
            !profile.join("runtime.json").exists(),
            "runtime metadata must be removed on EOF"
        );
    }
}

#[cfg(unix)]
#[test]
fn abrupt_termination_releases_owner_lock() {
    let root = unique_temp("kill");
    let profile = root.join("profile");
    write_token(&profile);

    let mut child = Command::new(env!("CARGO_BIN_EXE_junban-mcp"))
        .args(["--data-dir", profile.to_str().unwrap()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn junban-mcp");

    // Keep stdin open so the stdio server stays alive after temporary-owner startup.
    let stdin = child.stdin.take().expect("stdin");
    // Give the process time to acquire the temporary owner.
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if profile.join("runtime.json").exists() {
            break;
        }
        if let Ok(Some(status)) = child.try_wait() {
            let stderr = {
                let mut err = child.stderr.take();
                let mut buf = String::new();
                if let Some(ref mut err) = err {
                    let _ = std::io::Read::read_to_string(err, &mut buf);
                }
                buf
            };
            panic!("mcp exited early with {status}; stderr={stderr}");
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    assert!(
        profile.join("runtime.json").exists(),
        "mcp did not publish runtime metadata"
    );

    let pid = child.id();
    let kill_status = Command::new("kill")
        .args(["-9", &pid.to_string()])
        .status()
        .unwrap();
    assert!(kill_status.success());
    drop(stdin);
    let _ = child.wait();

    // OS releases the flock after process death even without graceful Drop.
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

#[cfg(unix)]
fn try_lock_once(profile: &std::path::Path) -> bool {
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

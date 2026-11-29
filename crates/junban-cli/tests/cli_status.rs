//! Process-level CLI status and JSON stdout purity tests.

use std::{
    fs,
    path::PathBuf,
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

use junban_server::TOKEN_FILE;
use junban_storage::ProfileOwner;
use serde_json::Value;

fn unique_temp(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "junban-cli-bin-{label}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

fn write_token(profile: &std::path::Path) {
    junban_storage::ensure_private_dir(profile).unwrap();
    junban_storage::write_private_file(
        &profile.join(TOKEN_FILE),
        format!("{}\n", "66".repeat(32)).as_bytes(),
    )
    .unwrap();
}

#[test]
fn json_status_emits_exactly_one_json_value_and_releases_lock() {
    let root = unique_temp("json-status");
    let profile = root.join("profile");
    write_token(&profile);

    let output = Command::new(env!("CARGO_BIN_EXE_junban"))
        .args(["--json", "--data-dir", profile.to_str().unwrap(), "status"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .expect("spawn junban");

    assert!(
        output.status.success(),
        "stderr={}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8(output.stdout).unwrap();
    let trimmed = stdout.trim_end_matches('\n');
    assert!(
        !trimmed.contains('\n'),
        "stdout must be one JSON value, got {stdout:?}"
    );
    let value: Value = serde_json::from_str(trimmed).expect("stdout JSON");
    assert_eq!(value["status"], "ok");
    assert_eq!(value["maintenance_active"], false);
    assert_eq!(value["restart_required"], false);
    assert_eq!(value["mode"], "temporary_owner");
    assert!(value.get("instance_id").is_some());

    // stderr may contain tracing but must not be required empty; lock must release.
    let owner = ProfileOwner::open(&profile).expect("lock released after CLI exit");
    drop(owner);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn status_commands_remain_readable_after_completed_restore() {
    let root = unique_temp("restore-status");
    let profile = root.join("profile");
    write_token(&profile);
    let owner = junban_server::LocalApiOwner::start(&profile).await.unwrap();
    let endpoint = owner.base_url();
    let token = "66".repeat(32);
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let backup = client
        .get(format!("{endpoint}/api/v1/backup"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .bytes()
        .await
        .unwrap();
    client
        .post(format!("{endpoint}/api/v1/backup/restore"))
        .bearer_auth(&token)
        .body(backup)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();

    let status = |args: &[&str]| {
        let credential = profile.join(TOKEN_FILE);
        let output = Command::new(env!("CARGO_BIN_EXE_junban"))
            .args([
                "--json",
                "--data-dir",
                profile.to_str().unwrap(),
                "--server",
                endpoint.as_str(),
                "--credential-file",
                credential.to_str().unwrap(),
            ])
            .args(args)
            .output()
            .expect("spawn junban");
        assert!(
            output.status.success(),
            "command {args:?}: {}",
            String::from_utf8_lossy(&output.stdout),
        );
        serde_json::from_slice::<Value>(&output.stdout).expect("status JSON")
    };
    let health = status(&["status"]);
    assert_eq!(health["status"], "ok");
    assert_eq!(health["maintenance_active"], true);
    assert_eq!(health["restart_required"], true);
    let maintenance = status(&["server", "maintenance"]);
    assert_eq!(maintenance["maintenance_active"], true);
    assert_eq!(maintenance["restart_required"], true);
    assert_eq!(maintenance["recovery_mode"], false);
    let recovery = status(&["server", "recovery", "status"]);
    assert_eq!(recovery["mode"], "normal");
    assert_eq!(recovery["restart_required"], true);
    owner.shutdown().await;
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn valid_recovery_marker_reports_typed_status_without_opening_database() {
    let root = unique_temp("recovery-marker-status");
    let profile = root.join("profile");
    junban_storage::ensure_private_dir(&profile).unwrap();
    let marker = profile.join(junban_storage::RECOVERY_REQUIRED_FILE);
    fs::write(
        &marker,
        b"{\"version\":1,\"reason\":\"catastrophic_restore\"}\n",
    )
    .unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_junban"))
        .args(["--json", "--data-dir", profile.to_str().unwrap(), "status"])
        .output()
        .expect("spawn junban");
    assert!(!output.status.success());
    let value: Value = serde_json::from_slice(&output.stdout).expect("error JSON");
    assert_eq!(value["error"]["code"], "recovery_required");
    assert!(marker.is_file());
    assert!(!profile.join("junban.sqlite3").exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn json_error_is_one_json_value_with_nonzero_exit() {
    let root = unique_temp("json-error");
    let profile = root.join("profile");
    fs::create_dir_all(&profile).unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_junban"))
        .args([
            "--json",
            "--data-dir",
            profile.to_str().unwrap(),
            "--server",
            "http://example.com",
            "status",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .expect("spawn junban");

    assert!(!output.status.success());
    let stdout = String::from_utf8(output.stdout).unwrap();
    let trimmed = stdout.trim_end_matches('\n');
    assert!(
        !trimmed.contains('\n'),
        "error stdout must be one JSON value, got {stdout:?}"
    );
    let value: Value = serde_json::from_str(trimmed).expect("error JSON");
    assert_eq!(value["error"]["code"], "server_cleartext_forbidden");
    fs::remove_dir_all(root).unwrap();
}

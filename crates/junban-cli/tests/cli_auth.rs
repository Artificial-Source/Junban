//! Process-level CLI credential management tests.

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
        "junban-cli-auth-{label}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

fn write_operator_token(profile: &std::path::Path) {
    fs::create_dir_all(profile).unwrap();
    fs::write(profile.join(TOKEN_FILE), format!("{}\n", "66".repeat(32))).unwrap();
}

fn junban() -> Command {
    Command::new(env!("CARGO_BIN_EXE_junban"))
}

#[test]
fn auth_create_list_revoke_round_trip_keeps_token_off_stdout() {
    let root = unique_temp("round-trip");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let token_path = root.join("agent.token");

    let create = junban()
        .args([
            "--json",
            "--data-dir",
            profile.to_str().unwrap(),
            "auth",
            "create",
            "--name",
            "agent",
            "--scope",
            "read",
            "--scope",
            "write",
            "--write-token",
            token_path.to_str().unwrap(),
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .expect("spawn create");
    assert!(
        create.status.success(),
        "stderr={}",
        String::from_utf8_lossy(&create.stderr)
    );
    let stdout = String::from_utf8(create.stdout).unwrap();
    let stderr = String::from_utf8(create.stderr).unwrap();
    let report: Value = serde_json::from_str(stdout.trim()).unwrap();
    let id = report["id"].as_str().unwrap().to_owned();
    let token = fs::read_to_string(&token_path).unwrap();
    let token = token.trim().to_owned();
    assert!(!token.is_empty());
    assert!(!stdout.contains(&token));
    assert!(!stderr.contains(&token));
    assert!(!stdout.contains("jba_"));
    assert_eq!(report["token_path"], token_path.to_str().unwrap());
    assert!(report.get("token").is_none());

    // No overwrite.
    let overwrite = junban()
        .args([
            "--json",
            "--data-dir",
            profile.to_str().unwrap(),
            "auth",
            "create",
            "--name",
            "agent2",
            "--scope",
            "read",
            "--write-token",
            token_path.to_str().unwrap(),
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .unwrap();
    assert!(!overwrite.status.success());
    let overwrite_out = String::from_utf8_lossy(&overwrite.stdout);
    let overwrite_err = String::from_utf8_lossy(&overwrite.stderr);
    assert!(!overwrite_out.contains(&token));
    assert!(!overwrite_err.contains(&token));
    assert_eq!(fs::read_to_string(&token_path).unwrap().trim(), token);

    let list = junban()
        .args([
            "--json",
            "--data-dir",
            profile.to_str().unwrap(),
            "auth",
            "list",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .unwrap();
    assert!(list.status.success());
    let list_out = String::from_utf8(list.stdout).unwrap();
    assert!(!list_out.contains(&token));
    let listed: Value = serde_json::from_str(list_out.trim()).unwrap();
    assert_eq!(listed["credentials"].as_array().unwrap().len(), 1);
    assert_eq!(listed["credentials"][0]["id"], id);

    let revoke = junban()
        .args([
            "--json",
            "--data-dir",
            profile.to_str().unwrap(),
            "auth",
            "revoke",
            &id,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .unwrap();
    assert!(
        revoke.status.success(),
        "stderr={}",
        String::from_utf8_lossy(&revoke.stderr)
    );
    let revoke_out = String::from_utf8(revoke.stdout).unwrap();
    assert!(!revoke_out.contains(&token));

    let list_after = junban()
        .args([
            "--json",
            "--data-dir",
            profile.to_str().unwrap(),
            "auth",
            "list",
        ])
        .output()
        .unwrap();
    let listed_after: Value =
        serde_json::from_str(String::from_utf8(list_after.stdout).unwrap().trim()).unwrap();
    assert!(listed_after["credentials"].as_array().unwrap().is_empty());

    // Lock released.
    let owner = ProfileOwner::open(&profile).unwrap();
    drop(owner);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn auth_create_cleans_token_file_when_server_rejects() {
    let root = unique_temp("cleanup");
    let profile = root.join("profile");
    write_operator_token(&profile);
    // Pre-seed an invalid operator token so the server rejects authenticated create after
    // the local owner starts... actually temporary owner loads token from file.
    // Use a bad scope via invalid name empty? empty name is clap-validated.
    // Use expires-at in the past so the server rejects after the private file is written.
    let token_path = root.join("doomed.token");
    let create = junban()
        .args([
            "--json",
            "--data-dir",
            profile.to_str().unwrap(),
            "auth",
            "create",
            "--name",
            "agent",
            "--scope",
            "read",
            "--write-token",
            token_path.to_str().unwrap(),
            "--expires-at",
            "2000-01-01T00:00:00Z",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .unwrap();
    assert!(!create.status.success());
    let stdout = String::from_utf8_lossy(&create.stdout);
    let stderr = String::from_utf8_lossy(&create.stderr);
    assert!(!token_path.exists(), "failed create must remove token file");
    assert!(!stdout.contains("jba_"));
    assert!(!stderr.contains("jba_"));
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn explicit_server_uses_credential_file_not_operator_token() {
    use junban_cli::auth::{create_credential, list_credentials};
    use junban_cli::{Session, SessionMode, TargetOptions};
    use junban_server::AutomationScope;

    let root = unique_temp("explicit");
    let profile = root.join("profile");
    write_operator_token(&profile);
    let operator_token_path = profile.join(TOKEN_FILE);
    let owner = junban_server::LocalApiOwner::start(&profile)
        .await
        .expect("start owner");
    let base = owner.base_url();

    let mut session = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: Some(base.clone()),
        credential_file: Some(operator_token_path.clone()),
    })
    .await
    .expect("explicit session");
    assert_eq!(session.mode(), SessionMode::Explicit);

    let token_path = root.join("auto.token");
    let created = create_credential(
        &mut session,
        "remote-agent",
        &[AutomationScope::Read],
        &token_path,
        None,
    )
    .await
    .expect("create over explicit server");
    assert!(token_path.is_file());
    let secret = fs::read_to_string(&token_path).unwrap();
    assert!(!created.id.is_empty());
    assert!(!format!("{created:?}").contains(secret.trim()));

    let listed = list_credentials(&mut session).await.unwrap();
    assert_eq!(listed.len(), 1);
    session.shutdown().await;

    // Automation credential cannot administer credentials.
    let mut auto_session = Session::connect(TargetOptions {
        profile_dir: profile.clone(),
        server: Some(base),
        credential_file: Some(token_path.clone()),
    })
    .await
    .expect("automation explicit session");
    let denied = list_credentials(&mut auto_session).await;
    assert!(denied.is_err());
    let err = denied.unwrap_err().to_string();
    assert!(!err.contains(secret.trim()));
    auto_session.shutdown().await;

    owner.shutdown().await;
    fs::remove_dir_all(root).unwrap();
}

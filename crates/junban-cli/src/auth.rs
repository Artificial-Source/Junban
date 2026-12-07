//! Operator credential management commands.

use std::{io, path::Path};

use jiff::Timestamp;
use junban_server::{
    AutomationScope, mint_automation_token, validate_credential_label, validate_scope_list,
};
use junban_storage::{
    create_owner_private_file, ensure_private_file_parent, remove_private_file_durable,
    sync_private_file_parent,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::CliError;
use crate::output::{self, OutputMode};
use crate::session::{ExactPostFailure, Session};

/// Result of a successful credential create (never includes the raw token).
#[derive(Debug, Clone, Serialize)]
pub struct CreateCredentialReport {
    pub id: String,
    pub label: String,
    pub scopes: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    pub created_at: String,
    pub token_path: String,
}

/// One listed credential.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListedCredential {
    pub id: String,
    pub label: String,
    pub scopes: Vec<AutomationScope>,
    pub created_at: Timestamp,
    #[serde(default)]
    pub expires_at: Option<Timestamp>,
}

#[derive(Debug, Deserialize)]
struct CredentialListResponse {
    credentials: Vec<ListedCredential>,
}

#[derive(Debug, Deserialize)]
struct CredentialDto {
    id: String,
    label: String,
    scopes: Vec<AutomationScope>,
    created_at: Timestamp,
    #[serde(default)]
    expires_at: Option<Timestamp>,
}

/// Create a credential: write the private token file first, then call the server.
pub async fn create_credential(
    session: &mut Session,
    label: &str,
    scopes: &[AutomationScope],
    write_token: &Path,
    expires_at: Option<Timestamp>,
) -> Result<CreateCredentialReport, CliError> {
    // Canonicalize every server-validated field before creating the only durable
    // copy of the secret. The exact canonical material is reused for reconciliation.
    let label = validate_credential_label(label)
        .map_err(|message| CliError::usage("invalid_credential_label", message))?;
    let scopes = validate_scope_list(scopes)
        .map_err(|message| CliError::usage("invalid_credential_scopes", message))?;
    if expires_at.is_some_and(|value| value <= Timestamp::now()) {
        return Err(CliError::usage(
            "invalid_credential_expiry",
            "expires-at must be in the future",
        ));
    }

    let id = Uuid::now_v7();
    let id_string = id.to_string();
    let token = mint_automation_token(&id);
    let body = serde_json::to_vec(&serde_json::json!({
        "id": &id_string,
        "label": &label,
        "scopes": &scopes,
        "expires_at": expires_at,
        "token": &token,
    }))
    .map_err(|error| CliError::runtime("credential_request_encode_failed", error.to_string()))?;

    // Sync both the secret and its directory entry before the server can register its hash.
    write_token_file_exclusive(write_token, &token)?;
    drop(token);
    let operation_id = Uuid::now_v7().to_string();

    for attempt in 0..2 {
        let response = session
            .post_json_authenticated_exact::<CredentialDto>(
                "/api/v1/auth/credentials",
                &body,
                &operation_id,
            )
            .await;
        match response {
            Ok(response)
                if response.id == id_string
                    && response.label == label
                    && response.scopes == scopes
                    && response.expires_at == expires_at =>
            {
                return Ok(CreateCredentialReport {
                    id: response.id,
                    label: response.label,
                    scopes: response.scopes.iter().map(ToString::to_string).collect(),
                    expires_at: response.expires_at.map(|value| value.to_string()),
                    created_at: response.created_at.to_string(),
                    token_path: write_token.display().to_string(),
                });
            }
            Err(ExactPostFailure::Local(error)) if attempt == 0 => {
                // No request was sent, so no server can hold this credential.
                let _ = remove_private_file_durable(write_token);
                return Err(error);
            }
            Err(ExactPostFailure::Rejected(error)) if attempt == 0 => {
                // A complete rejection proves this request did not register, but retain
                // the file: deletion after any server exchange is intentionally avoided.
                return Err(error);
            }
            Ok(_) | Err(_) if attempt == 0 => continue,
            Ok(_) | Err(_) => break,
        }
    }

    Err(CliError::runtime(
        "credential_create_outcome_unknown",
        format!(
            "credential creation outcome is unknown; token file {} was retained. List credentials and revoke id {} if it was registered",
            write_token.display(),
            id_string
        ),
    ))
}

/// List automation credentials (metadata only).
pub async fn list_credentials(session: &mut Session) -> Result<Vec<ListedCredential>, CliError> {
    let response = session
        .get_json_authenticated::<CredentialListResponse>("/api/v1/auth/credentials")
        .await?;
    Ok(response.credentials)
}

/// Revoke a credential by id (idempotent).
pub async fn revoke_credential(session: &mut Session, id: &str) -> Result<(), CliError> {
    let uuid = Uuid::parse_str(id)
        .map_err(|_| CliError::usage("invalid_credential_id", "credential id must be a UUID"))?;
    session
        .delete_authenticated(&format!("/api/v1/auth/credentials/{uuid}"))
        .await
}

pub fn emit_create(mode: OutputMode, report: &CreateCredentialReport) -> Result<(), CliError> {
    match mode {
        OutputMode::Json => output::write_json_success(report),
        OutputMode::Human => {
            output::write_human_line(&format!("created credential {}", report.id))?;
            output::write_human_line(&format!("label: {}", report.label))?;
            output::write_human_line(&format!("scopes: {}", report.scopes.join(",")))?;
            if let Some(expires_at) = &report.expires_at {
                output::write_human_line(&format!("expires_at: {expires_at}"))?;
            }
            output::write_human_line(&format!("token_path: {}", report.token_path))?;
            Ok(())
        }
    }
}

pub fn emit_list(mode: OutputMode, credentials: &[ListedCredential]) -> Result<(), CliError> {
    match mode {
        OutputMode::Json => output::write_json_success(&serde_json::json!({
            "credentials": credentials,
        })),
        OutputMode::Human => {
            if credentials.is_empty() {
                output::write_human_line("no automation credentials")?;
                return Ok(());
            }
            for credential in credentials {
                let scopes = credential
                    .scopes
                    .iter()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>()
                    .join(",");
                let expiry = credential
                    .expires_at
                    .map(|value| format!(" expires={value}"))
                    .unwrap_or_default();
                output::write_human_line(&format!(
                    "{}  {}  scopes={scopes}{expiry}",
                    credential.id, credential.label
                ))?;
            }
            Ok(())
        }
    }
}

pub fn emit_revoke(mode: OutputMode, id: &str) -> Result<(), CliError> {
    match mode {
        OutputMode::Json => output::write_json_success(&serde_json::json!({
            "revoked": id,
        })),
        OutputMode::Human => output::write_human_line(&format!("revoked credential {id}")),
    }
}

fn write_token_file_exclusive(path: &Path, token: &str) -> Result<(), CliError> {
    write_token_file_exclusive_with(path, token, sync_private_file_parent)
}

fn write_token_file_exclusive_with(
    path: &Path,
    token: &str,
    sync_parent: impl FnOnce(&Path) -> io::Result<()>,
) -> Result<(), CliError> {
    use std::io::Write;

    prepare_private_output_parent(path)?;
    let mut file = create_owner_private_file(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            CliError::usage(
                "token_path_exists",
                format!("refusing to overwrite existing path {}", path.display()),
            )
        } else {
            CliError::runtime(
                "token_path_write_failed",
                format!("could not write {}: {error}", path.display()),
            )
        }
    })?;
    if let Err(error) = file
        .write_all(token.as_bytes())
        .and_then(|()| file.write_all(b"\n"))
    {
        drop(file);
        let _ = remove_private_file_durable(path);
        return Err(CliError::runtime(
            "token_path_write_failed",
            format!("could not write {}: {error}", path.display()),
        ));
    }
    if let Err(error) = file.sync_all() {
        drop(file);
        let _ = remove_private_file_durable(path);
        return Err(CliError::runtime(
            "token_path_sync_failed",
            format!("could not sync {}: {error}", path.display()),
        ));
    }
    drop(file);
    sync_parent(path).map_err(|error| {
        CliError::runtime(
            "token_path_durability_uncertain",
            format!(
                "token file {} was written and retained, but its directory entry could not be synced; no registration was attempted: {error}",
                path.display()
            ),
        )
    })
}

pub(crate) fn prepare_private_output_parent(path: &Path) -> Result<(), CliError> {
    ensure_private_file_parent(path).map_err(|error| {
        CliError::runtime(
            "token_path_parent_failed",
            format!("could not prepare parent for {}: {error}", path.display()),
        )
    })
}

/// Parse `--scope` CLI values.
pub fn parse_scope(raw: &str) -> Result<AutomationScope, String> {
    raw.parse().map_err(str::to_owned)
}

/// Parse optional `--expires-at` instant.
pub fn parse_expires_at(raw: &str) -> Result<Timestamp, String> {
    raw.parse::<Timestamp>()
        .map_err(|error| format!("invalid expires-at instant: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::temp_dir::unique_temp as temp_root;
    use std::fs;

    #[test]
    fn same_label_test_profiles_keep_their_files_separate() {
        let first = temp_root("same-label");
        let second = temp_root("same-label");
        fs::write(first.join("fixture"), b"first").unwrap();
        fs::write(second.join("fixture"), b"second").unwrap();
        assert_eq!(fs::read(first.join("fixture")).unwrap(), b"first");
        fs::remove_dir_all(first).unwrap();
        assert_eq!(fs::read(second.join("fixture")).unwrap(), b"second");
        fs::remove_dir_all(second).unwrap();
    }

    #[test]
    fn parent_sync_failure_retains_complete_unregistered_secret() {
        let root = temp_root("sync-failure");
        let path = root.join("credential.token");
        let error = write_token_file_exclusive_with(&path, "fixture-secret", |destination| {
            assert_eq!(destination, path.as_path());
            assert_eq!(fs::read(destination).unwrap(), b"fixture-secret\n");
            Err(io::Error::other("injected directory sync failure"))
        })
        .unwrap_err();
        assert_eq!(error.code(), "token_path_durability_uncertain");
        assert!(error.to_string().contains("no registration was attempted"));
        assert_eq!(fs::read(&path).unwrap(), b"fixture-secret\n");
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn existing_parent_modes_are_never_changed_on_success_or_failure() {
        use std::os::unix::fs::PermissionsExt;

        for (index, mode) in [0o755, 0o2775].into_iter().enumerate() {
            let root = temp_root(&format!("parent-mode-{index}"));
            fs::set_permissions(&root, fs::Permissions::from_mode(mode)).unwrap();

            let success = root.join("success.token");
            write_token_file_exclusive(&success, "not-logged-secret").unwrap();
            assert_eq!(
                fs::metadata(&root).unwrap().permissions().mode() & 0o7777,
                mode
            );

            let error = write_token_file_exclusive(&success, "different secret").unwrap_err();
            assert_eq!(error.code(), "token_path_exists");
            assert_eq!(fs::read(&success).unwrap(), b"not-logged-secret\n");
            assert_eq!(
                fs::metadata(&root).unwrap().permissions().mode() & 0o7777,
                mode
            );

            fs::remove_dir_all(root).unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn newly_created_destination_parent_is_private() {
        use std::os::unix::fs::PermissionsExt;

        let root = temp_root("new-parent");
        fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
        let parent = root.join("intermediate").join("private");
        let path = parent.join("credential.token");
        write_token_file_exclusive(&path, "not-logged-secret").unwrap();

        assert_eq!(
            fs::metadata(root.join("intermediate"))
                .unwrap()
                .permissions()
                .mode()
                & 0o7777,
            0o700
        );
        assert_eq!(
            fs::metadata(&parent).unwrap().permissions().mode() & 0o7777,
            0o700
        );
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o7777,
            0o600
        );
        assert_eq!(
            fs::metadata(&root).unwrap().permissions().mode() & 0o7777,
            0o755
        );
        fs::remove_dir_all(root).unwrap();
    }
}

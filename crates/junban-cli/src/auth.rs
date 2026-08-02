//! Operator credential management commands.

use std::{fs, path::Path};

use jiff::Timestamp;
use junban_server::{AutomationScope, mint_automation_token};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::CliError;
use crate::output::{self, OutputMode};
use crate::session::Session;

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
    if scopes.is_empty() {
        return Err(CliError::usage(
            "scope_required",
            "at least one --scope is required",
        ));
    }
    let mut unique = std::collections::BTreeSet::new();
    for scope in scopes {
        if !unique.insert(*scope) {
            return Err(CliError::usage(
                "duplicate_scope",
                format!("duplicate scope `{scope}`"),
            ));
        }
    }
    let scopes: Vec<AutomationScope> = unique.into_iter().collect();

    if write_token.exists() {
        return Err(CliError::usage(
            "token_path_exists",
            format!(
                "refusing to overwrite existing path {}",
                write_token.display()
            ),
        ));
    }
    if let Some(parent) = write_token.parent()
        && !parent.as_os_str().is_empty()
        && !parent.exists()
    {
        fs::create_dir_all(parent).map_err(|error| {
            CliError::runtime(
                "token_path_parent_failed",
                format!(
                    "could not create parent for {}: {error}",
                    write_token.display()
                ),
            )
        })?;
    }

    let id = Uuid::now_v7();
    let token = mint_automation_token(&id);
    // Durably write the one-time secret before the server accepts the credential.
    write_token_file_exclusive(write_token, &token)?;

    let body = serde_json::json!({
        "id": id.to_string(),
        "label": label,
        "scopes": scopes,
        "expires_at": expires_at,
        "token": token,
    });
    // Drop token from this stack frame after the request body is built.
    drop(token);

    let response = match session
        .post_json_authenticated::<CredentialDto>("/api/v1/auth/credentials", &body)
        .await
    {
        Ok(response) => response,
        Err(error) => {
            // Server never accepted the credential: remove only the just-created file.
            let _ = fs::remove_file(write_token);
            return Err(error);
        }
    };

    if response.id != id.to_string() || response.label != label {
        let _ = fs::remove_file(write_token);
        return Err(CliError::runtime(
            "credential_response_mismatch",
            "server create response did not match the requested credential",
        ));
    }

    Ok(CreateCredentialReport {
        id: response.id,
        label: response.label,
        scopes: response.scopes.iter().map(ToString::to_string).collect(),
        expires_at: response.expires_at.map(|value| value.to_string()),
        created_at: response.created_at.to_string(),
        token_path: write_token.display().to_string(),
    })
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
    // create_new via temp+rename would allow races; use O_EXCL-style private write.
    use std::fs::OpenOptions;
    use std::io::Write;

    if let Some(parent) = path.parent() {
        junban_storage::ensure_private_dir(parent).map_err(|error| {
            CliError::runtime(
                "token_path_parent_failed",
                format!("could not prepare parent for {}: {error}", path.display()),
            )
        })?;
    }
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|error| {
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
    file.write_all(token.as_bytes()).map_err(|error| {
        let _ = fs::remove_file(path);
        CliError::runtime(
            "token_path_write_failed",
            format!("could not write {}: {error}", path.display()),
        )
    })?;
    file.write_all(b"\n").map_err(|error| {
        let _ = fs::remove_file(path);
        CliError::runtime(
            "token_path_write_failed",
            format!("could not write {}: {error}", path.display()),
        )
    })?;
    file.sync_all().map_err(|error| {
        let _ = fs::remove_file(path);
        CliError::runtime(
            "token_path_sync_failed",
            format!("could not sync {}: {error}", path.display()),
        )
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|error| {
            let _ = fs::remove_file(path);
            CliError::runtime(
                "token_path_chmod_failed",
                format!("could not set permissions on {}: {error}", path.display()),
            )
        })?;
    }
    Ok(())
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

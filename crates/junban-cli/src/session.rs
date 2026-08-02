//! Authenticated HTTP session over discovered or temporary local owners.

use std::time::Duration;

use junban_server::LocalApiOwner;
use reqwest::{Client, StatusCode, redirect::Policy};
use serde::Deserialize;
use serde::de::DeserializeOwned;

use crate::discovery::{
    ExplicitTarget, HEALTH_PROBE_TIMEOUT, HealthPayload, OWNER_RETRY_ATTEMPTS, OWNER_RETRY_DELAY,
    RuntimeHint, TargetOptions, load_credential_file, load_operator_token,
    metadata_address_is_loopback, read_runtime_hint, validate_explicit_server,
};
use crate::error::CliError;

/// How the session attached to an owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionMode {
    /// Attached to an already-running local owner via verified runtime metadata.
    Discovered,
    /// Started an in-process API-only owner for this process lifetime.
    TemporaryOwner,
    /// Explicit `--server` authority override with a credential file.
    Explicit,
}

/// Whether a failed exact POST is known to have stopped before registration.
pub(crate) enum ExactPostFailure {
    Local(CliError),
    Rejected(CliError),
    Ambiguous,
}

/// Shared CLI/MCP session. Holds at most one temporary owner.
pub struct Session {
    client: Client,
    base_url: String,
    /// Bearer loaded only after identity checks (or from an explicit credential file).
    bearer: Option<String>,
    instance_id: Option<String>,
    mode: SessionMode,
    local_owner: Option<LocalApiOwner>,
    /// Captured Authorization headers are never exposed; tests use [`HeaderProbe`].
    #[cfg(test)]
    pub(crate) authorization_send_attempted: bool,
}

impl Session {
    /// Build a redirect-disabled HTTP client for loopback and system-root HTTPS.
    pub fn build_http_client() -> Result<Client, CliError> {
        Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(30))
            .connect_timeout(HEALTH_PROBE_TIMEOUT)
            .no_proxy()
            .build()
            .map_err(|error| CliError::runtime("http_client_build_failed", error.to_string()))
    }

    /// Connect using discovery, explicit target rules, or temporary ownership.
    pub async fn connect(options: TargetOptions) -> Result<Self, CliError> {
        let client = Self::build_http_client()?;
        if let Some(server) = options.server.as_deref() {
            return Self::connect_explicit(client, server, options.credential_file.as_deref())
                .await;
        }
        Self::connect_local(client, options).await
    }

    async fn connect_explicit(
        client: Client,
        server: &str,
        credential_file: Option<&std::path::Path>,
    ) -> Result<Self, CliError> {
        let ExplicitTarget { base_url } = validate_explicit_server(server)?;
        let credential_path = credential_file.ok_or_else(|| {
            CliError::usage(
                "credential_file_required",
                "explicit --server requires --credential-file or JUNBAN_CREDENTIAL_FILE",
            )
        })?;
        let bearer = load_credential_file(credential_path)?;
        // Probe health without credentials so redirects/cleartext mistakes cannot leak a bearer.
        let _ = probe_health(&client, &base_url).await?;
        Ok(Self {
            client,
            base_url,
            bearer: Some(bearer),
            instance_id: None,
            mode: SessionMode::Explicit,
            local_owner: None,
            #[cfg(test)]
            authorization_send_attempted: false,
        })
    }

    async fn connect_local(client: Client, options: TargetOptions) -> Result<Self, CliError> {
        let mut last_busy = false;
        for attempt in 0..OWNER_RETRY_ATTEMPTS {
            if let Some(session) = try_discover_local(&client, &options.profile_dir).await? {
                return Ok(session);
            }

            match LocalApiOwner::start(options.profile_dir.clone()).await {
                Ok(owner) => {
                    let base_url = owner.base_url();
                    let instance_id = owner.instance_id().to_owned();
                    let health = probe_health(&client, &base_url).await?;
                    if health.instance_id != instance_id {
                        owner.shutdown().await;
                        return Err(CliError::runtime(
                            "instance_mismatch",
                            "temporary owner health instance_id did not match runtime metadata",
                        ));
                    }
                    let bearer = load_operator_token(&options.profile_dir)?;
                    return Ok(Self {
                        client,
                        base_url,
                        bearer: Some(bearer),
                        instance_id: Some(instance_id),
                        mode: SessionMode::TemporaryOwner,
                        local_owner: Some(owner),
                        #[cfg(test)]
                        authorization_send_attempted: false,
                    });
                }
                Err(junban_server::LocalApiOwnerError::AlreadyOwned) => {
                    last_busy = true;
                    if attempt + 1 < OWNER_RETRY_ATTEMPTS {
                        tokio::time::sleep(OWNER_RETRY_DELAY).await;
                        continue;
                    }
                }
                Err(error) => return Err(error.into()),
            }
        }
        if last_busy {
            return Err(CliError::busy(
                "profile_busy",
                "profile is already owned and no matching runtime became reachable",
            ));
        }
        Err(CliError::runtime(
            "session_connect_failed",
            "could not discover or start a local owner",
        ))
    }

    #[must_use]
    pub fn mode(&self) -> SessionMode {
        self.mode
    }

    #[must_use]
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    #[must_use]
    pub fn instance_id(&self) -> Option<&str> {
        self.instance_id.as_deref()
    }

    /// Perform an unauthenticated GET (used by status health).
    pub async fn get_json_public<T: DeserializeOwned>(&self, path: &str) -> Result<T, CliError> {
        let url = join_url(&self.base_url, path);
        let response = self
            .client
            .get(&url)
            .header("Host", host_header_for(&self.base_url)?)
            .send()
            .await
            .map_err(|error| map_transport_error(error, false))?;
        reject_redirect(&response)?;
        let status = response.status();
        let bytes = response
            .bytes()
            .await
            .map_err(|error| CliError::runtime("http_body_failed", error.to_string()))?;
        if !status.is_success() {
            return Err(CliError::runtime(
                "http_status",
                format!("GET {path} failed with status {status}"),
            ));
        }
        serde_json::from_slice(&bytes)
            .map_err(|error| CliError::runtime("http_decode_failed", error.to_string()))
    }

    /// Authenticated GET used by catalog and operator commands.
    pub async fn get_json_authenticated<T: DeserializeOwned>(
        &mut self,
        path: &str,
    ) -> Result<T, CliError> {
        let bytes = self
            .authenticated_exchange(reqwest::Method::GET, path, None::<&()>)
            .await?;
        serde_json::from_slice(&bytes)
            .map_err(|error| CliError::runtime("http_decode_failed", error.to_string()))
    }

    /// Authenticated JSON POST with a fresh operation id (safe to retry with the same id).
    pub async fn post_json_authenticated<T: DeserializeOwned>(
        &mut self,
        path: &str,
        body: &impl serde::Serialize,
    ) -> Result<T, CliError> {
        let bytes = self
            .authenticated_exchange(reqwest::Method::POST, path, Some(body))
            .await?;
        serde_json::from_slice(&bytes)
            .map_err(|error| CliError::runtime("http_decode_failed", error.to_string()))
    }

    /// Authenticated JSON POST whose serialized bytes and operation id are caller-owned.
    ///
    /// Credential creation uses this to replay one exact request after an ambiguous
    /// transport, body, decode, or response-validation outcome.
    pub(crate) async fn post_json_authenticated_exact<T: DeserializeOwned>(
        &mut self,
        path: &str,
        body: &[u8],
        operation_id: &str,
    ) -> Result<T, ExactPostFailure> {
        let bearer = self.bearer.as_deref().ok_or_else(|| {
            ExactPostFailure::Local(CliError::auth(
                "authorization_unavailable",
                "session has no bearer credential",
            ))
        })?;
        let url = join_url(&self.base_url, path);
        let host = host_header_for(&self.base_url).map_err(ExactPostFailure::Local)?;
        let request = self
            .client
            .post(&url)
            .header("Host", host)
            .header("Authorization", format!("Bearer {bearer}"))
            .header("Idempotency-Key", operation_id)
            .header("Content-Type", "application/json")
            .body(body.to_vec())
            .build()
            .map_err(|error| {
                ExactPostFailure::Local(CliError::runtime(
                    "http_request_build_failed",
                    error.to_string(),
                ))
            })?;
        #[cfg(test)]
        {
            self.authorization_send_attempted = true;
        }
        let response = self
            .client
            .execute(request)
            .await
            .map_err(|_| ExactPostFailure::Ambiguous)?;
        if response.status().is_redirection() {
            return Err(ExactPostFailure::Ambiguous);
        }
        let status = response.status();
        let bytes = response
            .bytes()
            .await
            .map_err(|_| ExactPostFailure::Ambiguous)?;
        if status.is_server_error() {
            return Err(ExactPostFailure::Ambiguous);
        }
        if !status.is_success() {
            return Err(ExactPostFailure::Rejected(map_error_envelope(
                status, &bytes, "POST", path,
            )));
        }
        serde_json::from_slice(&bytes).map_err(|_| ExactPostFailure::Ambiguous)
    }

    /// Authenticated DELETE with empty body.
    pub async fn delete_authenticated(&mut self, path: &str) -> Result<(), CliError> {
        let _ = self
            .authenticated_exchange(reqwest::Method::DELETE, path, None::<&()>)
            .await?;
        Ok(())
    }

    async fn authenticated_exchange(
        &mut self,
        method: reqwest::Method,
        path: &str,
        body: Option<&impl serde::Serialize>,
    ) -> Result<Vec<u8>, CliError> {
        let bearer = self.bearer.as_deref().ok_or_else(|| {
            CliError::auth(
                "authorization_unavailable",
                "session has no bearer credential",
            )
        })?;
        #[cfg(test)]
        {
            self.authorization_send_attempted = true;
        }
        let url = join_url(&self.base_url, path);
        let mut builder = self
            .client
            .request(method.clone(), &url)
            .header("Host", host_header_for(&self.base_url)?)
            .header("Authorization", format!("Bearer {bearer}"));
        if method != reqwest::Method::GET && method != reqwest::Method::DELETE {
            builder = builder.header("Idempotency-Key", uuid::Uuid::now_v7().to_string());
        }
        if let Some(body) = body {
            builder = builder
                .header("Content-Type", "application/json")
                .json(body);
        }
        let response = builder
            .send()
            .await
            .map_err(|error| map_transport_error(error, true))?;
        reject_redirect(&response)?;
        let status = response.status();
        let bytes = response
            .bytes()
            .await
            .map_err(|error| CliError::runtime("http_body_failed", error.to_string()))?
            .to_vec();
        if status.is_success() {
            return Ok(bytes);
        }
        Err(map_error_envelope(status, &bytes, method.as_str(), path))
    }

    /// Release a temporary owner if this session started one.
    pub async fn shutdown(mut self) {
        if let Some(owner) = self.local_owner.take() {
            owner.shutdown().await;
        }
    }
}

/// RAII-style helper: always shut down a temporary owner even when the command fails.
pub async fn with_session<T, F>(options: TargetOptions, work: F) -> Result<T, CliError>
where
    F: for<'a> AsyncFnOnce(&'a mut Session) -> Result<T, CliError>,
{
    let mut session = Session::connect(options).await?;
    let result = work(&mut session).await;
    session.shutdown().await;
    result
}

async fn try_discover_local(
    client: &Client,
    profile_dir: &std::path::Path,
) -> Result<Option<Session>, CliError> {
    let RuntimeHint::Present(metadata) = read_runtime_hint(profile_dir) else {
        return Ok(None);
    };
    if !metadata_address_is_loopback(&metadata) {
        // Automatic discovery never leaves loopback; ignore non-loopback hints.
        return Ok(None);
    }
    let base_url = format!("http://{}", metadata.address);
    let health = match probe_health(client, &base_url).await {
        Ok(health) => health,
        Err(_) => return Ok(None), // stale pid/port: ignore and fall through
    };
    if health.instance_id != metadata.instance_id {
        // Do not load or send the operator token to a mismatched process.
        return Ok(None);
    }
    let bearer = load_operator_token(profile_dir)?;
    Ok(Some(Session {
        client: client.clone(),
        base_url,
        bearer: Some(bearer),
        instance_id: Some(metadata.instance_id),
        mode: SessionMode::Discovered,
        local_owner: None,
        #[cfg(test)]
        authorization_send_attempted: false,
    }))
}

pub async fn probe_health(client: &Client, base_url: &str) -> Result<HealthPayload, CliError> {
    let url = join_url(base_url, "/api/v1/health");
    let response = client
        .get(&url)
        .header("Host", host_header_for(base_url)?)
        .timeout(HEALTH_PROBE_TIMEOUT)
        .send()
        .await
        .map_err(|error| map_transport_error(error, false))?;
    reject_redirect(&response)?;
    if !response.status().is_success() {
        return Err(CliError::runtime(
            "health_failed",
            format!("health probe failed with status {}", response.status()),
        ));
    }
    response
        .json::<HealthPayload>()
        .await
        .map_err(|error| CliError::runtime("health_decode_failed", error.to_string()))
}

fn reject_redirect(response: &reqwest::Response) -> Result<(), CliError> {
    if response.status().is_redirection() {
        return Err(CliError::runtime(
            "redirect_rejected",
            format!("refusing to follow HTTP redirect from {}", response.url()),
        ));
    }
    Ok(())
}

fn join_url(base: &str, path: &str) -> String {
    format!(
        "{}/{}",
        base.trim_end_matches('/'),
        path.trim_start_matches('/')
    )
}

fn host_header_for(base_url: &str) -> Result<String, CliError> {
    let url = url::Url::parse(base_url)
        .map_err(|error| CliError::runtime("invalid_base_url", error.to_string()))?;
    let host = url
        .host_str()
        .ok_or_else(|| CliError::runtime("invalid_base_url", "base URL missing host"))?;
    Ok(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    })
}

fn map_transport_error(error: reqwest::Error, authorization_attached: bool) -> CliError {
    // Transport failures after attaching Authorization still did not follow redirects.
    // Never format the Authorization header or bearer into the error message.
    let _ = authorization_attached;
    if error.is_timeout() {
        CliError::runtime("http_timeout", "HTTP request timed out")
    } else if error.is_connect() {
        CliError::runtime("http_connect_failed", "HTTP connect failed")
    } else {
        CliError::runtime("http_transport_failed", "HTTP transport failed")
    }
}

#[derive(Debug, Deserialize)]
struct ServerErrorEnvelope {
    error: ServerErrorBody,
}

#[derive(Debug, Deserialize)]
struct ServerErrorBody {
    code: String,
    message: String,
}

fn map_error_envelope(status: StatusCode, bytes: &[u8], method: &str, path: &str) -> CliError {
    if let Ok(envelope) = serde_json::from_slice::<ServerErrorEnvelope>(bytes) {
        // Never include raw response bytes in messages (may echo secrets in rare cases).
        let code = envelope.error.code;
        let message = envelope.error.message;
        return match status {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                CliError::auth(leak_stable_code(&code), message)
            }
            StatusCode::CONFLICT => CliError::runtime(leak_stable_code(&code), message),
            StatusCode::UNPROCESSABLE_ENTITY | StatusCode::BAD_REQUEST => {
                CliError::usage(leak_stable_code(&code), message)
            }
            _ => CliError::runtime(leak_stable_code(&code), message),
        };
    }
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => CliError::auth(
            "authentication_failed",
            format!("{method} {path} was rejected with status {status}"),
        ),
        _ => CliError::runtime(
            "http_status",
            format!("{method} {path} failed with status {status}"),
        ),
    }
}

/// Map server codes into &'static str without allocating unbounded dynamic codes.
fn leak_stable_code(code: &str) -> &'static str {
    match code {
        "authentication_required" => "authentication_required",
        "auth_rate_limited" => "auth_rate_limited",
        "operator_required" => "operator_required",
        "insufficient_scope" => "insufficient_scope",
        "credential_conflict" => "credential_conflict",
        "credential_bound_exceeded" => "credential_bound_exceeded",
        "credential_persist_failed" => "credential_persist_failed",
        "validation_error" => "validation_error",
        "invalid_json" => "invalid_json",
        "body_too_large" => "body_too_large",
        "not_found" => "not_found",
        "conflict" => "conflict",
        other => {
            // Bounded fallback: leak a short static-ish code for rare server codes.
            Box::leak(other.to_owned().into_boxed_str())
        }
    }
}

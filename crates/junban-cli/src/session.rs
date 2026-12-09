//! Authenticated HTTP session over discovered or temporary local owners.

use std::path::PathBuf;
use std::time::Duration;

use junban_server::{LocalApiOwner, LocalApiOwnerError, OwnerKeyPin, OwnerLifetime};
use reqwest::{Client, redirect::Policy};
use serde::de::DeserializeOwned;

use junban_server::{AutomationScope, PrincipalKindDto, PrincipalResponse};

use crate::discovery::{
    ExplicitTarget, HEALTH_PROBE_TIMEOUT, HealthPayload, LocalProfile, OWNER_RETRY_ATTEMPTS,
    OWNER_RETRY_DELAY, TargetOptions, load_credential_file, metadata_address_is_loopback,
    validate_explicit_server,
};
use crate::error::CliError;
use crate::executor::{
    CATALOG_JSON_BODY_LIMIT, ERROR_BODY_LIMIT, SMALL_JSON_BODY_LIMIT,
    map_error_envelope_for_bearer, read_bounded_body,
};

/// Live principal capabilities from the server authority (never from local credential metadata).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PrincipalCapabilities {
    pub kind: PrincipalKindDto,
    pub scopes: Vec<AutomationScope>,
}

impl PrincipalCapabilities {
    #[must_use]
    pub fn is_operator(&self) -> bool {
        matches!(self.kind, PrincipalKindDto::Operator)
    }

    #[must_use]
    pub fn has_scope(&self, scope: AutomationScope) -> bool {
        self.scopes.contains(&scope)
    }

    #[must_use]
    pub fn has_read(&self) -> bool {
        self.has_scope(AutomationScope::Read)
    }

    #[must_use]
    pub fn has_write(&self) -> bool {
        self.has_scope(AutomationScope::Write)
    }

    #[must_use]
    pub fn has_data(&self) -> bool {
        self.has_scope(AutomationScope::Data)
    }
}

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

/// Why an exact write has no verified reply.
#[derive(Debug)]
pub enum ExactPostFailure {
    /// Never dispatched: nothing reached an owner.
    Local(CliError),
    /// The owner answered with a refusal.
    Rejected(CliError),
    /// It may have been applied. Only the same bytes under the same operation ID are safe to send again.
    Ambiguous,
}

/// A write frozen for replay: the owner applies the same bytes under the same operation ID
/// at most once, and answers a repeat with the original receipt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExactWrite {
    pub method: &'static str,
    pub path: String,
    pub body: Option<Vec<u8>>,
    pub operation_id: uuid::Uuid,
    /// Refuse the write unless the owner still has this event history.
    pub event_epoch: Option<String>,
}

/// Rediscovery may be interrupted at any await. NeedsAttachment retains the
/// profile target but cannot dispatch, even if the old client still has a pool.
enum SessionCredential {
    Attached(String),
    NeedsAttachment,
}

/// Shared CLI/MCP session. Holds at most one temporary owner.
pub struct Session {
    client: Client,
    base_url: String,
    credential: SessionCredential,
    instance_id: Option<String>,
    mode: SessionMode,
    local_owner: Option<LocalApiOwner>,
    /// Retain the local target and fallback sharing policy for a safe reconnect.
    local_target: Option<(PathBuf, OwnerLifetime)>,
    /// Captured Authorization headers are never exposed; tests use [`HeaderProbe`].
    #[cfg(test)]
    pub(crate) authorization_send_attempted: bool,
}

impl Session {
    fn client_builder() -> reqwest::ClientBuilder {
        Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(30))
            // A closed Windows loopback port can take over a second to report
            // refusal. Let normal requests observe that definitive failure;
            // the unauthenticated discovery probe has its own 400 ms deadline.
            .connect_timeout(Duration::from_secs(5))
            .no_proxy()
    }

    /// Build a redirect-disabled HTTP client for explicit targets.
    pub fn build_http_client() -> Result<Client, CliError> {
        Self::client_builder()
            .build()
            .map_err(|error| CliError::runtime("http_client_build_failed", error.to_string()))
    }

    fn pinned_client(pin: OwnerKeyPin) -> Result<Client, CliError> {
        let config = pin
            .client_config()
            .map_err(|error| CliError::runtime("local_tls_config_failed", error.to_string()))?;
        Self::client_builder()
            .https_only(true)
            .tls_backend_preconfigured(config)
            .build()
            .map_err(|error| CliError::runtime("http_client_build_failed", error.to_string()))
    }

    /// Connect using discovery, explicit target rules, or temporary ownership.
    pub async fn connect(options: TargetOptions) -> Result<Self, CliError> {
        Self::connect_with_lifetime(options, OwnerLifetime::Shared).await
    }

    /// The lifetime applies only if this session needs to start a local owner.
    pub async fn connect_with_lifetime(
        options: TargetOptions,
        lifetime: OwnerLifetime,
    ) -> Result<Self, CliError> {
        if let Some(server) = options.server.as_deref() {
            let client = Self::build_http_client()?;
            return Self::connect_explicit(client, server, options.credential_file.as_deref())
                .await;
        }
        if options.credential_file.is_some() {
            return Err(CliError::usage(
                "server_required_for_credential_file",
                "--credential-file and JUNBAN_CREDENTIAL_FILE require --server",
            ));
        }
        Self::connect_local(options.profile_dir, lifetime).await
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
            credential: SessionCredential::Attached(bearer),
            instance_id: None,
            mode: SessionMode::Explicit,
            local_owner: None,
            local_target: None,
            #[cfg(test)]
            authorization_send_attempted: false,
        })
    }

    async fn connect_local(
        profile_dir: PathBuf,
        lifetime: OwnerLifetime,
    ) -> Result<Self, CliError> {
        let attachment = attach_local(&profile_dir, lifetime).await?;
        Ok(Self {
            client: attachment.client,
            base_url: attachment.base_url,
            credential: SessionCredential::Attached(attachment.bearer),
            instance_id: Some(attachment.instance_id),
            mode: attachment.mode,
            local_owner: attachment.local_owner,
            local_target: Some((profile_dir, lifetime)),
            #[cfg(test)]
            authorization_send_attempted: false,
        })
    }

    /// Discovered local sessions may reconnect once after a definitive connect failure.
    pub(crate) fn can_reconnect_discovered_connect(&self) -> bool {
        matches!(self.mode, SessionMode::Discovered) && self.local_target.is_some()
    }

    /// Re-attach through verified discovery or exclusive temporary ownership.
    ///
    /// Only definitive pre-dispatch connect failures reach this path.
    pub(crate) async fn reconnect_local_after_discovered_connect_failure(
        &mut self,
    ) -> Result<(), CliError> {
        if !self.can_reconnect_discovered_connect() {
            return Err(CliError::runtime(
                "session_reconnect_unavailable",
                "local reconnect is only available for discovered local sessions",
            ));
        }
        debug_assert!(self.local_owner.is_none());
        self.credential = SessionCredential::NeedsAttachment;
        self.instance_id = None;
        self.ensure_attached().await
    }

    pub(crate) async fn ensure_attached(&mut self) -> Result<(), CliError> {
        if matches!(self.credential, SessionCredential::NeedsAttachment) {
            let (profile, lifetime) = self.local_target.as_ref().ok_or_else(|| {
                CliError::runtime(
                    "session_reconnect_unavailable",
                    "missing local profile target",
                )
            })?;
            // Do not consume the target or commit partial state before the await.
            *self = Self::connect_local(profile.clone(), *lifetime).await?;
        }
        Ok(())
    }

    /// On definitive connect failure for a discovered local session, reconnect once.
    ///
    /// Returns `Ok(())` so the caller can retry the same request against the replacement
    /// session. Explicit remote targets, temporary owners, timeouts, body/decode/status
    /// errors, and non-connect transport failures are returned unchanged.
    async fn retry_after_discovered_connect_failure(
        &mut self,
        error: CliError,
    ) -> Result<(), CliError> {
        if error.code() != "http_connect_failed" || !self.can_reconnect_discovered_connect() {
            return Err(error);
        }
        self.reconnect_local_after_discovered_connect_failure()
            .await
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

    pub(crate) fn client(&self) -> &Client {
        &self.client
    }

    pub(crate) fn bearer_str(&self) -> Result<&str, CliError> {
        match &self.credential {
            SessionCredential::Attached(bearer) => Ok(bearer),
            SessionCredential::NeedsAttachment => Err(CliError::runtime(
                "attachment_required",
                "local session must reattach before dispatch",
            )),
        }
    }

    #[cfg(test)]
    pub(crate) fn mark_authorization_attempted(&mut self) {
        self.authorization_send_attempted = true;
    }

    /// Perform an unauthenticated GET (used by status health).
    ///
    /// Discovered local sessions get one bounded reconnect on definitive connect failure,
    /// matching authenticated GET/catalog handoff. Explicit targets never reconnect.
    pub async fn get_json_public<T: DeserializeOwned>(
        &mut self,
        path: &str,
    ) -> Result<T, CliError> {
        self.ensure_attached().await?;
        match self.get_json_public_once(path).await {
            Ok(value) => Ok(value),
            Err(error) => {
                self.retry_after_discovered_connect_failure(error).await?;
                self.get_json_public_once(path).await
            }
        }
    }

    async fn get_json_public_once<T: DeserializeOwned>(&self, path: &str) -> Result<T, CliError> {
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
        let bytes = read_small_response(response).await?;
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
            .authenticated_exchange(
                reqwest::Method::GET,
                path,
                None::<&()>,
                SMALL_JSON_BODY_LIMIT,
            )
            .await?;
        serde_json::from_slice(&bytes)
            .map_err(|error| CliError::runtime("http_decode_failed", error.to_string()))
    }

    /// Authenticated GET of a resource collection, which may outgrow an operator reply.
    pub async fn get_resource<T: DeserializeOwned>(&mut self, path: &str) -> Result<T, CliError> {
        let bytes = self
            .authenticated_exchange(
                reqwest::Method::GET,
                path,
                None::<&()>,
                CATALOG_JSON_BODY_LIMIT,
            )
            .await?;
        serde_json::from_slice(&bytes)
            .map_err(|error| CliError::runtime("http_decode_failed", error.to_string()))
    }

    /// Open the committed-event stream after `since` in the history named by `event_epoch`.
    ///
    /// The response is returned unread, whatever its status: the live feed decides which
    /// statuses mean retry, reset, or stop.
    pub(crate) async fn open_events(
        &mut self,
        event_epoch: &uuid::Uuid,
        since: u64,
    ) -> Result<reqwest::Response, CliError> {
        self.ensure_attached().await?;
        match self.open_events_once(event_epoch, since).await {
            Ok(response) => Ok(response),
            Err(error) => {
                self.retry_after_discovered_connect_failure(error).await?;
                self.open_events_once(event_epoch, since).await
            }
        }
    }

    async fn open_events_once(
        &mut self,
        event_epoch: &uuid::Uuid,
        since: u64,
    ) -> Result<reqwest::Response, CliError> {
        #[cfg(test)]
        {
            self.mark_authorization_attempted();
        }
        let bearer = self.bearer_str()?;
        let url = join_url(
            &self.base_url,
            &format!("/api/v1/events?event_epoch={event_epoch}&since={since}"),
        );
        let response = self
            .client
            .get(&url)
            .header("Host", host_header_for(&self.base_url)?)
            .header("Authorization", format!("Bearer {bearer}"))
            .header("Accept", "text/event-stream")
            .header("Last-Event-ID", since.to_string())
            // The stream stays open; the feed watches for silence instead of a total deadline.
            .timeout(Duration::MAX)
            .send()
            .await
            .map_err(|error| map_transport_error(error, true))?;
        reject_redirect(&response)?;
        Ok(response)
    }

    /// Fetch live principal kind and exact scope names from server authority.
    ///
    /// MCP and CLI must not trust local credential-file metadata for filtering.
    pub async fn principal_capabilities(&mut self) -> Result<PrincipalCapabilities, CliError> {
        let response: PrincipalResponse = self
            .get_json_authenticated("/api/v1/auth/principal")
            .await?;
        Ok(PrincipalCapabilities {
            kind: response.kind,
            scopes: response.scopes,
        })
    }

    /// Authenticated JSON POST with a fresh operation id (safe to retry with the same id).
    pub async fn post_json_authenticated<T: DeserializeOwned>(
        &mut self,
        path: &str,
        body: &impl serde::Serialize,
    ) -> Result<T, CliError> {
        let bytes = self
            .authenticated_exchange(
                reqwest::Method::POST,
                path,
                Some(body),
                SMALL_JSON_BODY_LIMIT,
            )
            .await?;
        serde_json::from_slice(&bytes)
            .map_err(|error| CliError::runtime("http_decode_failed", error.to_string()))
    }

    /// Send a frozen write. See [`ExactWrite`] for the replay guarantee.
    pub async fn write_exact<T: DeserializeOwned>(
        &mut self,
        write: &ExactWrite,
    ) -> Result<T, ExactPostFailure> {
        self.write_exact_within(write, CATALOG_JSON_BODY_LIMIT)
            .await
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
        let operation_id = uuid::Uuid::parse_str(operation_id).map_err(|error| {
            ExactPostFailure::Local(CliError::usage("invalid_operation_id", error.to_string()))
        })?;
        let write = ExactWrite {
            method: "POST",
            path: path.to_owned(),
            body: Some(body.to_vec()),
            operation_id,
            event_epoch: None,
        };
        self.write_exact_within(&write, SMALL_JSON_BODY_LIMIT).await
    }

    async fn write_exact_within<T: DeserializeOwned>(
        &mut self,
        write: &ExactWrite,
        reply_limit: usize,
    ) -> Result<T, ExactPostFailure> {
        self.ensure_attached()
            .await
            .map_err(ExactPostFailure::Local)?;
        match self.write_exact_once(write, reply_limit).await {
            Err(ExactPostFailure::Local(error)) => {
                self.retry_after_discovered_connect_failure(error)
                    .await
                    .map_err(ExactPostFailure::Local)?;
                self.write_exact_once(write, reply_limit).await
            }
            other => other,
        }
    }

    async fn write_exact_once<T: DeserializeOwned>(
        &mut self,
        write: &ExactWrite,
        reply_limit: usize,
    ) -> Result<T, ExactPostFailure> {
        let build_failed = |error: String| {
            ExactPostFailure::Local(CliError::runtime("http_request_build_failed", error))
        };
        let method = reqwest::Method::from_bytes(write.method.as_bytes())
            .map_err(|error| build_failed(error.to_string()))?;
        let bearer = self.bearer_str().map_err(ExactPostFailure::Local)?;
        let url = join_url(&self.base_url, &write.path);
        let host = host_header_for(&self.base_url).map_err(ExactPostFailure::Local)?;
        let mut request = self
            .client
            .request(method, &url)
            .header("Host", host)
            .header("Authorization", format!("Bearer {bearer}"))
            .header("Idempotency-Key", write.operation_id.to_string());
        if let Some(epoch) = &write.event_epoch {
            request = request.header("X-Junban-Event-Epoch", epoch);
        }
        if let Some(body) = &write.body {
            request = request
                .header("Content-Type", "application/json")
                .body(body.clone());
        }
        let request = request
            .build()
            .map_err(|error| build_failed(error.to_string()))?;
        #[cfg(test)]
        {
            self.authorization_send_attempted = true;
        }
        let response = self.client.execute(request).await.map_err(|error| {
            if error.is_connect() {
                ExactPostFailure::Local(map_transport_error(error, true))
            } else {
                ExactPostFailure::Ambiguous
            }
        })?;
        if response.status().is_redirection() {
            return Err(ExactPostFailure::Ambiguous);
        }
        let status = response.status();
        let limit = if status.is_success() {
            reply_limit
        } else {
            ERROR_BODY_LIMIT
        };
        let bytes = read_bounded_body(response, limit)
            .await
            .map_err(|_| ExactPostFailure::Ambiguous)?;
        if status.is_server_error() {
            return Err(ExactPostFailure::Ambiguous);
        }
        if !status.is_success() {
            return Err(ExactPostFailure::Rejected(map_error_envelope_for_bearer(
                status,
                &bytes,
                write.method,
                &write.path,
                self.bearer_str().map_err(ExactPostFailure::Local)?,
            )));
        }
        serde_json::from_slice(&bytes).map_err(|_| ExactPostFailure::Ambiguous)
    }

    /// Authenticated DELETE with empty body.
    pub async fn delete_authenticated(&mut self, path: &str) -> Result<(), CliError> {
        let _ = self
            .authenticated_exchange(
                reqwest::Method::DELETE,
                path,
                None::<&()>,
                SMALL_JSON_BODY_LIMIT,
            )
            .await?;
        Ok(())
    }

    async fn authenticated_exchange(
        &mut self,
        method: reqwest::Method,
        path: &str,
        body: Option<&impl serde::Serialize>,
        reply_limit: usize,
    ) -> Result<Vec<u8>, CliError> {
        self.ensure_attached().await?;
        match self
            .authenticated_exchange_once(method.clone(), path, body, reply_limit)
            .await
        {
            Ok(bytes) => Ok(bytes),
            Err(error) => {
                self.retry_after_discovered_connect_failure(error).await?;
                self.authenticated_exchange_once(method, path, body, reply_limit)
                    .await
            }
        }
    }

    async fn authenticated_exchange_once(
        &mut self,
        method: reqwest::Method,
        path: &str,
        body: Option<&impl serde::Serialize>,
        reply_limit: usize,
    ) -> Result<Vec<u8>, CliError> {
        #[cfg(test)]
        {
            self.mark_authorization_attempted();
        }
        let bearer = self.bearer_str()?;
        let url = join_url(&self.base_url, path);
        let mut builder = self
            .client
            .request(method.clone(), &url)
            .header("Host", host_header_for(&self.base_url)?)
            .header("Authorization", format!("Bearer {bearer}"));
        // Credential admin and similar operator routes do not require Idempotency-Key.
        // Catalog mutations go through RequestPlan, which sets the header from OpenAPI.
        if method != reqwest::Method::GET && method != reqwest::Method::DELETE && body.is_some() {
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
        let limit = if status.is_success() {
            reply_limit
        } else {
            ERROR_BODY_LIMIT
        };
        let bytes = read_bounded_body(response, limit).await?;
        if status.is_success() {
            return Ok(bytes);
        }
        Err(map_error_envelope_for_bearer(
            status,
            &bytes,
            method.as_str(),
            path,
            bearer,
        ))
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
    let mut session = Session::connect_with_lifetime(options, OwnerLifetime::Command).await?;
    let result = work(&mut session).await;
    session.shutdown().await;
    result
}

/// Verified local attachment produced by discovery or temporary ownership.
struct LocalAttachment {
    client: Client,
    base_url: String,
    bearer: String,
    instance_id: String,
    mode: SessionMode,
    local_owner: Option<LocalApiOwner>,
}

/// Discover an existing owner or take exclusive temporary ownership.
async fn attach_local(
    profile_dir: &std::path::Path,
    lifetime: OwnerLifetime,
) -> Result<LocalAttachment, CliError> {
    if let Some(attachment) = try_discover_local(profile_dir, None).await? {
        return Ok(attachment);
    }

    let owner = match LocalApiOwner::start_with_lifetime(profile_dir, lifetime).await {
        Ok(owner) => owner,
        Err(LocalApiOwnerError::AlreadyOwned) => {
            // A desktop, server or persistent MCP session can hold the lock
            // before publishing its listener. Retry discovery, never SQLite.
            for _ in 1..OWNER_RETRY_ATTEMPTS {
                tokio::time::sleep(OWNER_RETRY_DELAY).await;
                if let Some(attachment) = try_discover_local(profile_dir, None).await? {
                    return Ok(attachment);
                }
            }
            return Err(LocalApiOwnerError::AlreadyOwned.into());
        }
        Err(error) => return Err(error.into()),
    };
    match try_discover_local(profile_dir, Some(&owner)).await {
        Ok(Some(mut attachment)) => {
            attachment.mode = SessionMode::TemporaryOwner;
            attachment.local_owner = Some(owner);
            Ok(attachment)
        }
        result => {
            owner.shutdown().await;
            Err(result.err().unwrap_or_else(|| {
                CliError::runtime(
                    "instance_mismatch",
                    "temporary owner did not match verified discovery metadata and health",
                )
            }))
        }
    }
}

async fn try_discover_local(
    profile_dir: &std::path::Path,
    expected: Option<&LocalApiOwner>,
) -> Result<Option<LocalAttachment>, CliError> {
    let invalid_authority = |error| {
        CliError::auth(
            "profile_authority_unverified",
            format!("could not verify the local profile directory or its authority files: {error}"),
        )
    };
    let profile = match LocalProfile::open(profile_dir) {
        Ok(profile) => profile,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        #[cfg(unix)]
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(CliError::auth(
                "profile_authority_unverified",
                format!(
                    "cannot verify local profile directory {profile_dir:?}: {error}. \
                     Verify that you own this directory, then set its permissions to 700 (chmod 700 <path>)."
                ),
            ));
        }
        Err(error) => return Err(invalid_authority(error)),
    };
    let metadata = profile.runtime_metadata().map_err(invalid_authority)?;
    if let Some(metadata) = metadata
        && expected.is_none_or(|owner| {
            metadata.address == owner.address()
                && metadata.owner_key_pin == owner.owner_key_pin()
                && metadata.instance_id == owner.instance_id()
        })
        && metadata_address_is_loopback(&metadata)
    {
        let base_url = format!("https://{}", metadata.address);
        let client = Session::pinned_client(metadata.owner_key_pin)?;
        if let Ok(health) = probe_health(&client, &base_url).await
            && health.instance_id == metadata.instance_id
        {
            if expected.is_none() && metadata.lifetime == OwnerLifetime::Command {
                return Err(CliError::busy(
                    "profile_busy",
                    "another command is using the profile",
                ));
            }
            // The pin and bearer come from the same verified, held directory.
            return Ok(Some(LocalAttachment {
                client,
                base_url,
                bearer: profile.load_operator_token()?,
                instance_id: metadata.instance_id,
                mode: SessionMode::Discovered,
                local_owner: None,
            }));
        }
    }
    // Do not start an owner on a token path that is linked or otherwise unsafe.
    // This opens the entry for validation only; it never reads the bearer.
    if expected.is_none() {
        profile.verify_token_path().map_err(invalid_authority)?;
    }
    Ok(None)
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
    let bytes = read_small_response(response).await?;
    serde_json::from_slice(&bytes)
        .map_err(|error| CliError::runtime("health_decode_failed", error.to_string()))
}

async fn read_small_response(response: reqwest::Response) -> Result<Vec<u8>, CliError> {
    let limit = if response.status().is_success() {
        SMALL_JSON_BODY_LIMIT
    } else {
        ERROR_BODY_LIMIT
    };
    read_bounded_body(response, limit).await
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

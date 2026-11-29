//! Verified local-owner discovery and explicit target validation.

use std::{
    fs,
    io::{self, Read},
    net::IpAddr,
    path::{Path, PathBuf},
    time::Duration,
};

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::Dir;
use junban_server::{RUNTIME_FILE, RuntimeMetadata, TOKEN_FILE, default_profile_dir};
use serde::Deserialize;
use url::Url;

use crate::error::CliError;

/// Short unauthenticated health probe timeout used before any bearer is sent.
pub const HEALTH_PROBE_TIMEOUT: Duration = Duration::from_millis(400);
/// Bounded backoff while another process holds the profile lock.
pub const OWNER_RETRY_ATTEMPTS: u32 = 20;
pub const OWNER_RETRY_DELAY: Duration = Duration::from_millis(50);

/// Shared target selection inputs for CLI and MCP.
#[derive(Debug, Clone)]
pub struct TargetOptions {
    pub profile_dir: PathBuf,
    pub server: Option<String>,
    pub credential_file: Option<PathBuf>,
}

impl TargetOptions {
    /// Resolve profile path defaults without inventing a second profile scheme.
    #[must_use]
    pub fn with_defaults(
        profile_dir: Option<PathBuf>,
        server: Option<String>,
        credential_file: Option<PathBuf>,
    ) -> Self {
        Self {
            profile_dir: profile_dir.unwrap_or_else(default_profile_dir),
            server,
            credential_file: credential_file
                .or_else(|| std::env::var_os("JUNBAN_CREDENTIAL_FILE").map(PathBuf::from)),
        }
    }
}

/// Validated explicit server authority.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplicitTarget {
    pub base_url: String,
}

/// Health confirms readiness and instance continuity, not transport identity.
#[derive(Debug, Deserialize)]
pub struct HealthPayload {
    pub status: String,
    pub instance_id: String,
}

/// Pins the verified profile directory across the TLS handshake and bearer read.
pub(crate) struct LocalProfile(Dir);

impl LocalProfile {
    pub(crate) fn open(path: &Path) -> io::Result<Self> {
        #[cfg(unix)]
        let file = open_owned_directory(path, 0o022)?;
        #[cfg(windows)]
        let file = open_windows_owner_directory(path)?;
        Ok(Self(Dir::from_std_file(file)))
    }

    pub(crate) fn runtime_metadata(&self) -> io::Result<Option<RuntimeMetadata>> {
        let Some(mut file) = self.open_authority_file(RUNTIME_FILE)? else {
            return Ok(None);
        };
        let mut data = Vec::new();
        file.read_to_end(&mut data)?;
        Ok(RuntimeMetadata::parse(&data).ok())
    }

    pub(crate) fn verify_token_path(&self) -> io::Result<()> {
        self.open_authority_file(TOKEN_FILE).map(drop)
    }

    fn open_authority_file(&self, name: &str) -> io::Result<Option<fs::File>> {
        let mut options = cap_std::fs::OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No);
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NONBLOCK);
        }
        let file = match self.0.open_with(name, &options) {
            Ok(file) => file.into_std(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        #[cfg(unix)]
        verify_unix_owner(&metadata, 0o022)?;
        #[cfg(windows)]
        {
            reject_windows_reparse_point(&metadata)?;
            verify_windows_owner_acl(&file)?;
        }
        Ok(Some(file))
    }

    pub(crate) fn load_operator_token(&self) -> Result<String, CliError> {
        let read = || -> io::Result<String> {
            let mut file = self
                .open_authority_file(TOKEN_FILE)?
                .ok_or(io::ErrorKind::NotFound)?;
            let mut raw = String::new();
            file.read_to_string(&mut raw)?;
            Ok(raw)
        };
        let raw = read().map_err(|error| {
            CliError::auth(
                "operator_token_unreadable",
                format!("could not read operator token from the verified profile: {error}"),
            )
        })?;
        let token = raw.trim();
        if token.len() < 64 {
            return Err(CliError::auth(
                "operator_token_invalid",
                "operator token is missing or too short",
            ));
        }
        Ok(token.to_owned())
    }
}

#[cfg(unix)]
pub(crate) fn open_owned_directory(path: &Path, forbidden_mode: u32) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt as _;
    let path = path.components().collect::<PathBuf>();
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(path)?;
    verify_unix_owner(&file.metadata()?, forbidden_mode)?;
    Ok(file)
}

#[cfg(unix)]
fn verify_unix_owner(metadata: &fs::Metadata, forbidden_mode: u32) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt as _;
    // SAFETY: geteuid takes no arguments and reads process state.
    #[allow(unsafe_code)]
    let uid = unsafe { libc::geteuid() };
    if metadata.uid() != uid || metadata.mode() & forbidden_mode != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn reject_windows_reparse_point(metadata: &fs::Metadata) -> io::Result<()> {
    use std::os::windows::fs::MetadataExt as _;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

#[cfg(windows)]
fn open_windows_owner_directory(path: &Path) -> io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt as _;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY, READ_CONTROL,
    };

    let path = path.components().collect::<PathBuf>();
    let file = fs::OpenOptions::new()
        .access_mode(FILE_LIST_DIRECTORY | READ_CONTROL)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = file.metadata()?;
    reject_windows_reparse_point(&metadata)?;
    if !metadata.is_dir() {
        return Err(io::ErrorKind::NotADirectory.into());
    }
    verify_windows_owner_acl(&file)?;
    Ok(file)
}

#[cfg(windows)]
fn verify_windows_owner_acl(file: &fs::File) -> io::Result<()> {
    use std::{
        mem,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        ptr,
    };
    use windows_sys::Win32::{
        Foundation::{ERROR_SUCCESS, LocalFree},
        Security::{
            ACCESS_ALLOWED_ACE, ACE_HEADER,
            Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
            DACL_SECURITY_INFORMATION, EqualSid, GetAce, GetSecurityDescriptorControl,
            GetTokenInformation, OWNER_SECURITY_INFORMATION, SE_DACL_PROTECTED,
            SECURITY_MAX_SID_SIZE, TOKEN_QUERY, TOKEN_USER, TokenUser,
        },
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };

    let mut token = ptr::null_mut();
    // SAFETY: the process pseudo-handle is valid; token is a writable out-pointer.
    #[allow(unsafe_code)]
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: OpenProcessToken returned a valid owned handle.
    #[allow(unsafe_code)]
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    let mut user = [0_usize;
        (mem::size_of::<TOKEN_USER>() + SECURITY_MAX_SID_SIZE as usize)
            .div_ceil(mem::size_of::<usize>())];
    let mut written = 0;
    // SAFETY: user is aligned and sized for TOKEN_USER and any Windows SID.
    #[allow(unsafe_code)]
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            user.as_mut_ptr().cast(),
            mem::size_of_val(&user) as u32,
            &mut written,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let (mut owner, mut acl, mut descriptor) = (ptr::null_mut(), ptr::null_mut(), ptr::null_mut());
    // SAFETY: the file handle is live and each non-null output is writable.
    #[allow(unsafe_code)]
    let status = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            ptr::null_mut(),
            &mut acl,
            ptr::null_mut(),
            &mut descriptor,
        )
    };
    if status != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(status.cast_signed()));
    }
    // Junban installs one protected allow ACE for the owner; reject anything broader.
    // SAFETY: GetSecurityInfo and GetTokenInformation returned initialized structures
    // and SIDs; GetAce returns an ACE within the live LocalAlloc descriptor.
    #[allow(unsafe_code)]
    let verified = unsafe {
        let user_sid = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let mut ace = ptr::null_mut();
        let mut control = 0;
        let mut revision = 0;
        !owner.is_null()
            && !acl.is_null()
            && GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) != 0
            && control & SE_DACL_PROTECTED != 0
            && EqualSid(owner, user_sid) != 0
            && (*acl).AceCount == 1
            && GetAce(acl, 0, &mut ace) != 0
            && (*ace.cast::<ACE_HEADER>()).AceType == 0 // ACCESS_ALLOWED_ACE_TYPE
            && EqualSid(owner, ptr::addr_of_mut!((*ace.cast::<ACCESS_ALLOWED_ACE>()).SidStart).cast()) != 0
    };
    // SAFETY: successful GetSecurityInfo allocated descriptor with LocalAlloc.
    #[allow(unsafe_code)]
    let _ = unsafe { LocalFree(descriptor) };
    if !verified {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

/// Validate an explicit `--server` URL before any network dial.
pub fn validate_explicit_server(raw: &str) -> Result<ExplicitTarget, CliError> {
    let url = Url::parse(raw).map_err(|error| {
        CliError::usage(
            "invalid_server_url",
            format!("invalid --server URL: {error}"),
        )
    })?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(CliError::usage(
            "server_url_userinfo_forbidden",
            "--server must not include URL userinfo",
        ));
    }
    if url.fragment().is_some() {
        return Err(CliError::usage(
            "server_url_fragment_forbidden",
            "--server must not include a URL fragment",
        ));
    }
    let host = url
        .host_str()
        .ok_or_else(|| CliError::usage("invalid_server_url", "--server URL must include a host"))?;
    let is_loopback = host_is_loopback(host);
    match url.scheme() {
        "https" => {}
        "http" if is_loopback => {}
        "http" => {
            return Err(CliError::usage(
                "server_cleartext_forbidden",
                "non-loopback --server targets require https",
            ));
        }
        other => {
            return Err(CliError::usage(
                "invalid_server_url",
                format!("unsupported --server scheme '{other}'"),
            ));
        }
    }
    // Normalize to origin + path without trailing ambiguity; keep path if provided.
    let mut base = url.clone();
    base.set_query(None);
    base.set_fragment(None);
    let mut base_url = base.to_string();
    if base_url.ends_with('/') {
        base_url.pop();
    }
    Ok(ExplicitTarget { base_url })
}

/// True when automatic discovery may use this metadata address.
#[must_use]
pub fn metadata_address_is_loopback(metadata: &RuntimeMetadata) -> bool {
    metadata.address.ip().is_loopback()
}

/// Load a credential bearer from an explicit private file path.
pub fn load_credential_file(path: &Path) -> Result<String, CliError> {
    let raw = fs::read_to_string(path).map_err(|error| {
        CliError::auth(
            "credential_file_unreadable",
            format!("could not read credential file {}: {error}", path.display()),
        )
    })?;
    let token = raw.trim();
    if token.is_empty() {
        return Err(CliError::auth(
            "credential_file_empty",
            "credential file is empty",
        ));
    }
    Ok(token.to_owned())
}

fn host_is_loopback(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.parse::<IpAddr>()
        .map(|ip| ip.is_loopback())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::{host_is_loopback, validate_explicit_server};

    #[test]
    fn rejects_userinfo_fragment_and_cleartext_remote() {
        assert_eq!(
            validate_explicit_server("https://user:pass@example.com/api")
                .unwrap_err()
                .code(),
            "server_url_userinfo_forbidden"
        );
        assert_eq!(
            validate_explicit_server("https://example.com/api#frag")
                .unwrap_err()
                .code(),
            "server_url_fragment_forbidden"
        );
        assert_eq!(
            validate_explicit_server("http://example.com")
                .unwrap_err()
                .code(),
            "server_cleartext_forbidden"
        );
        assert!(validate_explicit_server("http://127.0.0.1:4219").is_ok());
        assert!(validate_explicit_server("https://example.com").is_ok());
    }

    #[test]
    fn localhost_is_loopback() {
        assert!(host_is_loopback("localhost"));
        assert!(host_is_loopback("127.0.0.1"));
        assert!(!host_is_loopback("example.com"));
    }
}

use getrandom::fill;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

pub(crate) const DESKTOP_RUNTIME_CONFIG_FORMAT: &str = "junban-desktop-runtime";
pub(crate) const DESKTOP_RUNTIME_CONFIG_VERSION: u8 = 2;
pub(crate) const DEFAULT_DESKTOP_SERVER_PORT: u16 = 4822;
pub(crate) const MAX_DESKTOP_HOSTNAMES: usize = 8;
const DESKTOP_RUNTIME_TOKEN_FORMAT: &str = "junban-desktop-runtime-token";
const DESKTOP_RUNTIME_TOKEN_VERSION: u8 = 1;
const CONFIG_DIRECTORY: &str = "desktop-runtime";
const CONFIG_FILE: &str = "runtime-config.json";
const CONFIG_TEMP_FILE: &str = "runtime-config.json.tmp";
const TOKEN_FILE: &str = "api-token.json";
const TOKEN_TEMP_FILE: &str = "api-token.json.tmp";
const CONFIG_MAX_BYTES: u64 = 4096;
const DNS_NAME_MAX_BYTES: usize = 253;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PersistedDesktopRuntimeConfig {
    pub(crate) format: String,
    pub(crate) version: u8,
    pub(crate) port: u16,
    pub(crate) hosted_access: bool,
    pub(crate) hostnames: Vec<String>,
    pub(crate) config_generation: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PersistedDesktopRuntimeConfigV1 {
    format: String,
    version: u8,
    port: u16,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PersistedDesktopRuntimeToken {
    format: String,
    version: u8,
    api_token: String,
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct DesktopRuntimeLaunchConfig {
    pub(crate) port: u16,
    pub(crate) hosted_access: bool,
    pub(crate) hostnames: Vec<String>,
    pub(crate) config_generation: u32,
    pub(crate) api_token: String,
}

impl fmt::Debug for DesktopRuntimeLaunchConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("DesktopRuntimeLaunchConfig")
            .field("port", &self.port)
            .field("hosted_access", &self.hosted_access)
            .field("hostnames", &self.hostnames)
            .field("config_generation", &self.config_generation)
            .field("api_token", &"[REDACTED]")
            .finish()
    }
}

#[derive(Clone, Debug)]
pub(crate) struct DesktopRuntimePaths {
    pub(crate) directory: PathBuf,
    pub(crate) config: PathBuf,
    pub(crate) config_temp: PathBuf,
    pub(crate) token: PathBuf,
    pub(crate) token_temp: PathBuf,
    pub(crate) log_directory: PathBuf,
    pub(crate) log: PathBuf,
}

impl DesktopRuntimePaths {
    pub(crate) fn new(app_data: &Path) -> Self {
        let directory = app_data.join(CONFIG_DIRECTORY);
        Self {
            config: directory.join(CONFIG_FILE),
            config_temp: directory.join(CONFIG_TEMP_FILE),
            token: directory.join(TOKEN_FILE),
            token_temp: directory.join(TOKEN_TEMP_FILE),
            log_directory: directory.join("logs"),
            log: directory.join("logs").join("sidecar.log"),
            directory,
        }
    }
}

#[cfg(unix)]
fn restrict_directory(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|error| error.to_string())
}

#[cfg(not(unix))]
fn restrict_directory(_path: &Path) -> Result<(), String> {
    // Windows files inherit the same-user ACL from Tauri's application data directory.
    Ok(())
}

fn ensure_plain_directory(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {
            restrict_directory(path)
        }
        Ok(_) => Err("DESKTOP_RUNTIME_CONFIG_PATH_INVALID".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            fs::create_dir_all(path).map_err(|_| "DESKTOP_RUNTIME_CONFIG_CREATE_FAILED")?;
            let metadata =
                fs::symlink_metadata(path).map_err(|_| "DESKTOP_RUNTIME_CONFIG_CREATE_FAILED")?;
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Err("DESKTOP_RUNTIME_CONFIG_PATH_INVALID".into());
            }
            restrict_directory(path)?;
            sync_directory(path.parent().unwrap_or(path))
        }
        Err(_) => Err("DESKTOP_RUNTIME_CONFIG_PATH_INVALID".into()),
    }
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> Result<(), String> {
    File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(|_| "DESKTOP_RUNTIME_CONFIG_SYNC_FAILED".into())
}

#[cfg(not(unix))]
fn sync_directory(_path: &Path) -> Result<(), String> {
    // Windows atomic replacement uses synced file contents; inherited ACLs and
    // rename semantics are the supported directory durability boundary.
    Ok(())
}

fn generate_token() -> Result<String, String> {
    let mut token = [0_u8; 32];
    fill(&mut token).map_err(|_| "DESKTOP_RUNTIME_TOKEN_GENERATION_FAILED")?;
    Ok(hex::encode(token))
}

fn valid_token(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

pub(crate) fn normalize_hostnames(values: Vec<String>) -> Result<Vec<String>, String> {
    if values.len() > MAX_DESKTOP_HOSTNAMES {
        return Err("DESKTOP_RUNTIME_HOSTNAMES_INVALID".into());
    }

    let mut normalized = BTreeSet::new();
    for value in values {
        if !value.is_ascii() || value.chars().any(char::is_control) {
            return Err("DESKTOP_RUNTIME_HOSTNAMES_INVALID".into());
        }
        let hostname = value.trim().to_ascii_lowercase();
        if hostname.is_empty()
            || hostname.len() > DNS_NAME_MAX_BYTES
            || hostname.starts_with('.')
            || hostname.ends_with('.')
            || hostname.contains([':', '/', '\\', '*', '?', '#', '@', '[', ']', '%'])
            || hostname == "localhost"
            || hostname.ends_with(".localhost")
            || hostname.parse::<Ipv4Addr>().is_ok()
        {
            return Err("DESKTOP_RUNTIME_HOSTNAMES_INVALID".into());
        }
        for label in hostname.split('.') {
            if label.is_empty()
                || label.len() > 63
                || label.starts_with("xn--")
                || !label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                || !label
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                || !label
                    .as_bytes()
                    .last()
                    .is_some_and(u8::is_ascii_alphanumeric)
            {
                return Err("DESKTOP_RUNTIME_HOSTNAMES_INVALID".into());
            }
        }
        normalized.insert(hostname);
    }
    Ok(normalized.into_iter().collect())
}

fn validate_config(
    mut config: PersistedDesktopRuntimeConfig,
) -> Result<PersistedDesktopRuntimeConfig, String> {
    if config.format != DESKTOP_RUNTIME_CONFIG_FORMAT
        || config.version != DESKTOP_RUNTIME_CONFIG_VERSION
        || config.port == 0
        || config.config_generation == 0
    {
        return Err("DESKTOP_RUNTIME_CONFIG_INVALID".into());
    }
    let normalized = normalize_hostnames(config.hostnames.clone())
        .map_err(|_| "DESKTOP_RUNTIME_CONFIG_INVALID".to_string())?;
    if normalized != config.hostnames || (config.hosted_access && normalized.is_empty()) {
        return Err("DESKTOP_RUNTIME_CONFIG_INVALID".into());
    }
    config.hostnames = normalized;
    Ok(config)
}

fn validate_v1(
    config: PersistedDesktopRuntimeConfigV1,
) -> Result<PersistedDesktopRuntimeConfigV1, String> {
    if config.format != DESKTOP_RUNTIME_CONFIG_FORMAT || config.version != 1 || config.port == 0 {
        return Err("DESKTOP_RUNTIME_CONFIG_INVALID".into());
    }
    Ok(config)
}

fn validate_token(
    token: PersistedDesktopRuntimeToken,
) -> Result<PersistedDesktopRuntimeToken, String> {
    if token.format != DESKTOP_RUNTIME_TOKEN_FORMAT
        || token.version != DESKTOP_RUNTIME_TOKEN_VERSION
        || !valid_token(&token.api_token)
    {
        return Err("DESKTOP_RUNTIME_TOKEN_INVALID".into());
    }
    Ok(token)
}

fn read_bounded(path: &Path, read_error: &str, invalid_error: &str) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path).map_err(|_| read_error.to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > CONFIG_MAX_BYTES
    {
        return Err(invalid_error.into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    File::open(path)
        .and_then(|file| file.take(CONFIG_MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|_| read_error.to_string())?;
    if bytes.len() as u64 > CONFIG_MAX_BYTES {
        return Err(invalid_error.into());
    }
    Ok(bytes)
}

fn reject_temporary(path: &Path, error_code: &str) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Ok(_) => Err(error_code.into()),
        Err(_) => Err(error_code.into()),
    }
}

fn read_config(paths: &DesktopRuntimePaths) -> Result<PersistedDesktopRuntimeConfig, String> {
    reject_temporary(&paths.config_temp, "DESKTOP_RUNTIME_CONFIG_INVALID")?;
    let bytes = read_bounded(
        &paths.config,
        "DESKTOP_RUNTIME_CONFIG_READ_FAILED",
        "DESKTOP_RUNTIME_CONFIG_INVALID",
    )?;
    if let Ok(config) = serde_json::from_slice::<PersistedDesktopRuntimeConfig>(&bytes) {
        return validate_config(config);
    }

    let v1 = serde_json::from_slice::<PersistedDesktopRuntimeConfigV1>(&bytes)
        .map_err(|_| "DESKTOP_RUNTIME_CONFIG_INVALID")?;
    let v1 = validate_v1(v1)?;
    let migrated = PersistedDesktopRuntimeConfig {
        format: DESKTOP_RUNTIME_CONFIG_FORMAT.into(),
        version: DESKTOP_RUNTIME_CONFIG_VERSION,
        port: v1.port,
        hosted_access: false,
        hostnames: Vec::new(),
        config_generation: 1,
    };
    write_config(paths, &migrated)?;
    Ok(migrated)
}

fn read_token(paths: &DesktopRuntimePaths) -> Result<PersistedDesktopRuntimeToken, String> {
    reject_temporary(&paths.token_temp, "DESKTOP_RUNTIME_TOKEN_INVALID")?;
    let bytes = read_bounded(
        &paths.token,
        "DESKTOP_RUNTIME_TOKEN_READ_FAILED",
        "DESKTOP_RUNTIME_TOKEN_INVALID",
    )?;
    let token = serde_json::from_slice(&bytes).map_err(|_| "DESKTOP_RUNTIME_TOKEN_INVALID")?;
    validate_token(token)
}

#[cfg(not(windows))]
fn atomic_replace(source: &Path, destination: &Path) -> Result<(), String> {
    fs::rename(source, destination).map_err(|_| "DESKTOP_RUNTIME_CONFIG_WRITE_FAILED".into())
}

#[cfg(windows)]
fn atomic_replace(source: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let destination: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    // SAFETY: the fixed paths are represented by live, NUL-terminated UTF-16 buffers.
    let moved = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if moved == 0 {
        return Err("DESKTOP_RUNTIME_CONFIG_WRITE_FAILED".into());
    }
    Ok(())
}

fn write_private_json<T: Serialize>(
    directory: &Path,
    temporary: &Path,
    destination: &Path,
    value: &T,
) -> Result<(), String> {
    ensure_plain_directory(directory)?;
    let bytes = serde_json::to_vec(value).map_err(|_| "DESKTOP_RUNTIME_CONFIG_WRITE_FAILED")?;
    if bytes.len() as u64 > CONFIG_MAX_BYTES {
        return Err("DESKTOP_RUNTIME_CONFIG_INVALID".into());
    }
    match fs::symlink_metadata(temporary) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Ok(metadata)
            if metadata.is_file()
                && !metadata.file_type().is_symlink()
                && metadata.len() <= CONFIG_MAX_BYTES =>
        {
            fs::remove_file(temporary).map_err(|_| "DESKTOP_RUNTIME_CONFIG_WRITE_FAILED")?;
        }
        _ => return Err("DESKTOP_RUNTIME_CONFIG_WRITE_FAILED".into()),
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(temporary)
        .map_err(|_| "DESKTOP_RUNTIME_CONFIG_WRITE_FAILED")?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "DESKTOP_RUNTIME_CONFIG_SYNC_FAILED")?;
    drop(file);
    atomic_replace(temporary, destination)?;
    sync_directory(directory)
}

fn write_config(
    paths: &DesktopRuntimePaths,
    config: &PersistedDesktopRuntimeConfig,
) -> Result<(), String> {
    write_private_json(&paths.directory, &paths.config_temp, &paths.config, config)
}

fn write_token(
    paths: &DesktopRuntimePaths,
    token: &PersistedDesktopRuntimeToken,
) -> Result<(), String> {
    write_private_json(&paths.directory, &paths.token_temp, &paths.token, token)
}

fn default_config(port: u16) -> PersistedDesktopRuntimeConfig {
    PersistedDesktopRuntimeConfig {
        format: DESKTOP_RUNTIME_CONFIG_FORMAT.into(),
        version: DESKTOP_RUNTIME_CONFIG_VERSION,
        port,
        hosted_access: false,
        hostnames: Vec::new(),
        config_generation: 1,
    }
}

fn load_or_create_persisted_config(
    paths: &DesktopRuntimePaths,
) -> Result<PersistedDesktopRuntimeConfig, String> {
    ensure_plain_directory(&paths.directory)?;
    match fs::symlink_metadata(&paths.config) {
        Ok(_) => read_config(paths),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            reject_temporary(&paths.config_temp, "DESKTOP_RUNTIME_CONFIG_INVALID")?;
            let config = default_config(DEFAULT_DESKTOP_SERVER_PORT);
            write_config(paths, &config)?;
            Ok(config)
        }
        Err(_) => Err("DESKTOP_RUNTIME_CONFIG_READ_FAILED".into()),
    }
}

fn load_or_create_token(paths: &DesktopRuntimePaths) -> Result<String, String> {
    match fs::symlink_metadata(&paths.token) {
        Ok(_) => read_token(paths).map(|token| token.api_token),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            reject_temporary(&paths.token_temp, "DESKTOP_RUNTIME_TOKEN_INVALID")?;
            let token = PersistedDesktopRuntimeToken {
                format: DESKTOP_RUNTIME_TOKEN_FORMAT.into(),
                version: DESKTOP_RUNTIME_TOKEN_VERSION,
                api_token: generate_token()?,
            };
            write_token(paths, &token)?;
            Ok(token.api_token)
        }
        Err(_) => Err("DESKTOP_RUNTIME_TOKEN_READ_FAILED".into()),
    }
}

fn launch_config(
    persisted: PersistedDesktopRuntimeConfig,
    api_token: String,
) -> DesktopRuntimeLaunchConfig {
    DesktopRuntimeLaunchConfig {
        port: persisted.port,
        hosted_access: persisted.hosted_access,
        hostnames: persisted.hostnames,
        config_generation: persisted.config_generation,
        api_token,
    }
}

pub(crate) fn load_or_create_config(
    paths: &DesktopRuntimePaths,
) -> Result<DesktopRuntimeLaunchConfig, String> {
    let persisted = load_or_create_persisted_config(paths)?;
    Ok(launch_config(persisted, load_or_create_token(paths)?))
}

fn next_generation(current: u32) -> Result<u32, String> {
    current
        .checked_add(1)
        .ok_or_else(|| "DESKTOP_RUNTIME_CONFIG_GENERATION_EXHAUSTED".into())
}

fn repairable_plain_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| {
        metadata.is_file()
            && !metadata.file_type().is_symlink()
            && metadata.len() <= CONFIG_MAX_BYTES
    })
}

pub(crate) fn replace_config_port(
    paths: &DesktopRuntimePaths,
    port: u16,
) -> Result<DesktopRuntimeLaunchConfig, String> {
    if port == 0 {
        return Err("DESKTOP_RUNTIME_PORT_INVALID".into());
    }
    ensure_plain_directory(&paths.directory)?;
    let persisted = match load_or_create_persisted_config(paths) {
        Ok(mut persisted) => {
            persisted.port = port;
            persisted.config_generation = next_generation(persisted.config_generation)?;
            persisted
        }
        Err(error)
            if error == "DESKTOP_RUNTIME_CONFIG_INVALID"
                && repairable_plain_file(&paths.config) =>
        {
            default_config(port)
        }
        Err(error) => return Err(error),
    };
    write_config(paths, &persisted)?;
    let api_token = match read_token(paths) {
        Ok(token) => token.api_token,
        Err(error)
            if error == "DESKTOP_RUNTIME_TOKEN_INVALID" && repairable_plain_file(&paths.token) =>
        {
            let token = PersistedDesktopRuntimeToken {
                format: DESKTOP_RUNTIME_TOKEN_FORMAT.into(),
                version: DESKTOP_RUNTIME_TOKEN_VERSION,
                api_token: generate_token()?,
            };
            write_token(paths, &token)?;
            token.api_token
        }
        Err(error) if error == "DESKTOP_RUNTIME_TOKEN_READ_FAILED" && !paths.token.exists() => {
            load_or_create_token(paths)?
        }
        Err(error) => return Err(error),
    };
    Ok(launch_config(persisted, api_token))
}

pub(crate) fn replace_hosted_access(
    paths: &DesktopRuntimePaths,
    hosted_access: bool,
    hostnames: Vec<String>,
) -> Result<DesktopRuntimeLaunchConfig, String> {
    let hostnames = normalize_hostnames(hostnames)?;
    if hosted_access && hostnames.is_empty() {
        return Err("DESKTOP_RUNTIME_HOSTNAME_REQUIRED".into());
    }
    let mut persisted = load_or_create_persisted_config(paths)?;
    let api_token = load_or_create_token(paths)?;
    persisted.hosted_access = hosted_access;
    persisted.hostnames = hostnames;
    persisted.config_generation = next_generation(persisted.config_generation)?;
    write_config(paths, &persisted)?;
    Ok(launch_config(persisted, api_token))
}

pub(crate) fn rotate_api_token(
    paths: &DesktopRuntimePaths,
) -> Result<DesktopRuntimeLaunchConfig, String> {
    let persisted = load_or_create_persisted_config(paths)?;
    match fs::symlink_metadata(&paths.token) {
        Ok(metadata)
            if !metadata.is_file()
                || metadata.file_type().is_symlink()
                || metadata.len() > CONFIG_MAX_BYTES =>
        {
            return Err("DESKTOP_RUNTIME_TOKEN_INVALID".into());
        }
        Ok(_) => reject_temporary(&paths.token_temp, "DESKTOP_RUNTIME_TOKEN_INVALID")?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            reject_temporary(&paths.token_temp, "DESKTOP_RUNTIME_TOKEN_INVALID")?
        }
        Err(_) => return Err("DESKTOP_RUNTIME_TOKEN_READ_FAILED".into()),
    }
    let token = PersistedDesktopRuntimeToken {
        format: DESKTOP_RUNTIME_TOKEN_FORMAT.into(),
        version: DESKTOP_RUNTIME_TOKEN_VERSION,
        api_token: generate_token()?,
    };
    write_token(paths, &token)?;
    Ok(launch_config(persisted, token.api_token))
}

pub(crate) fn ensure_log_directory(paths: &DesktopRuntimePaths) -> Result<(), String> {
    ensure_plain_directory(&paths.directory)?;
    ensure_plain_directory(&paths.log_directory)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture() -> (PathBuf, DesktopRuntimePaths) {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let root = std::env::temp_dir().join(format!("junban-runtime-config-{suffix}"));
        fs::create_dir_all(&root).expect("fixture");
        let paths = DesktopRuntimePaths::new(&root);
        (root, paths)
    }

    #[test]
    fn creates_and_reloads_one_separate_256_bit_token() {
        let (root, paths) = fixture();
        let first = load_or_create_config(&paths).expect("create config");
        let second = load_or_create_config(&paths).expect("reload config");
        assert_eq!(first, second);
        assert_eq!(first.api_token.len(), 64);
        assert_eq!(first.port, DEFAULT_DESKTOP_SERVER_PORT);
        assert!(!first.hosted_access);
        assert!(first.hostnames.is_empty());
        assert_eq!(first.config_generation, 1);
        let public_config = fs::read_to_string(&paths.config).expect("public config");
        assert!(!public_config.contains("apiToken"));
        assert!(!public_config.contains(&first.api_token));
        let private_token = fs::read_to_string(&paths.token).expect("private token");
        assert!(private_token.contains(&first.api_token));
        assert!(!format!("{first:?}").contains(&first.api_token));
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[test]
    fn migrates_strict_v1_to_hosted_off_v2_without_changing_port_or_token() {
        let (root, paths) = fixture();
        ensure_plain_directory(&paths.directory).expect("config directory");
        fs::write(
            &paths.config,
            r#"{"format":"junban-desktop-runtime","version":1,"port":4933}"#,
        )
        .expect("v1 config");
        let token = PersistedDesktopRuntimeToken {
            format: DESKTOP_RUNTIME_TOKEN_FORMAT.into(),
            version: DESKTOP_RUNTIME_TOKEN_VERSION,
            api_token: "a".repeat(64),
        };
        write_token(&paths, &token).expect("token");

        let migrated = load_or_create_config(&paths).expect("migrate");
        assert_eq!(migrated.port, 4933);
        assert_eq!(migrated.api_token, "a".repeat(64));
        assert!(!migrated.hosted_access);
        assert!(migrated.hostnames.is_empty());
        assert_eq!(migrated.config_generation, 1);
        let persisted: PersistedDesktopRuntimeConfig =
            serde_json::from_slice(&fs::read(&paths.config).unwrap()).unwrap();
        assert_eq!(persisted.version, 2);
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[test]
    fn rejects_ambiguous_or_non_strict_config_without_migrating() {
        let (root, paths) = fixture();
        ensure_plain_directory(&paths.directory).expect("config directory");
        fs::write(
            &paths.config,
            r#"{"format":"junban-desktop-runtime","version":1,"port":4822,"hostedAccess":true}"#,
        )
        .expect("ambiguous v1 config");
        assert_eq!(
            load_or_create_config(&paths),
            Err("DESKTOP_RUNTIME_CONFIG_INVALID".into())
        );
        fs::write(
            &paths.config,
            serde_json::to_vec(&default_config(4822)).unwrap(),
        )
        .unwrap();
        fs::write(&paths.config_temp, b"partial").unwrap();
        assert_eq!(
            load_or_create_config(&paths),
            Err("DESKTOP_RUNTIME_CONFIG_INVALID".into())
        );
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[test]
    fn normalizes_deduplicates_and_bounds_exact_dns_hostnames() {
        assert_eq!(
            normalize_hostnames(vec![
                "Device.Example.TS.Net".into(),
                " device.example.ts.net ".into(),
                "other.tailnet.ts.net".into(),
            ])
            .unwrap(),
            vec!["device.example.ts.net", "other.tailnet.ts.net"]
        );
        for invalid in [
            "https://device.example.ts.net",
            "device.example.ts.net:443",
            "device.example.ts.net/path",
            "*.example.ts.net",
            "device_example.ts.net",
            "device..example.ts.net",
            "éxample.ts.net",
            "xn--xample-9ua.ts.net",
            "127.0.0.1",
            "localhost",
        ] {
            assert_eq!(
                normalize_hostnames(vec![invalid.into()]),
                Err("DESKTOP_RUNTIME_HOSTNAMES_INVALID".into()),
                "{invalid}"
            );
        }
        assert_eq!(
            normalize_hostnames(vec!["host.example".into(); MAX_DESKTOP_HOSTNAMES + 1]),
            Err("DESKTOP_RUNTIME_HOSTNAMES_INVALID".into())
        );
    }

    #[test]
    fn hosted_and_port_updates_increment_generation_and_preserve_token() {
        let (root, paths) = fixture();
        let original = load_or_create_config(&paths).expect("runtime config");
        assert_eq!(
            replace_hosted_access(&paths, true, Vec::new()),
            Err("DESKTOP_RUNTIME_HOSTNAME_REQUIRED".into())
        );
        let hosted = replace_hosted_access(
            &paths,
            true,
            vec![
                "Device.Tailnet.TS.Net".into(),
                "device.tailnet.ts.net".into(),
            ],
        )
        .expect("hosted config");
        assert!(hosted.hosted_access);
        assert_eq!(hosted.hostnames, ["device.tailnet.ts.net"]);
        assert_eq!(hosted.config_generation, original.config_generation + 1);
        assert_eq!(hosted.api_token, original.api_token);

        let moved = replace_config_port(&paths, 4933).expect("port update");
        assert_eq!(moved.port, 4933);
        assert!(moved.hosted_access);
        assert_eq!(moved.hostnames, hosted.hostnames);
        assert_eq!(moved.config_generation, hosted.config_generation + 1);
        assert_eq!(moved.api_token, original.api_token);
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[test]
    fn corrupt_config_fails_closed_until_explicit_port_reset() {
        let (root, paths) = fixture();
        ensure_plain_directory(&paths.directory).expect("config directory");
        fs::write(&paths.config, b"{bad json").expect("corrupt config");
        assert_eq!(
            load_or_create_config(&paths),
            Err("DESKTOP_RUNTIME_CONFIG_INVALID".into())
        );
        let reset = replace_config_port(&paths, 4933).expect("explicit reset");
        assert_eq!(reset.port, 4933);
        assert!(!reset.hosted_access);
        assert_eq!(reset.config_generation, 1);
        assert_eq!(load_or_create_config(&paths).expect("reloaded"), reset);
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[test]
    fn rotation_atomically_replaces_the_token_and_never_changes_config() {
        let (root, paths) = fixture();
        let original = load_or_create_config(&paths).expect("runtime config");
        let config_before = fs::read(&paths.config).unwrap();
        let rotated = rotate_api_token(&paths).expect("rotate token");
        assert_ne!(rotated.api_token, original.api_token);
        assert_eq!(rotated.port, original.port);
        assert_eq!(rotated.config_generation, original.config_generation);
        assert_eq!(fs::read(&paths.config).unwrap(), config_before);
        assert_eq!(load_or_create_config(&paths).expect("reloaded"), rotated);
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[test]
    fn corrupt_token_fails_closed_until_explicit_repair() {
        let (root, paths) = fixture();
        let original = load_or_create_config(&paths).expect("runtime config");
        fs::write(&paths.token, b"{bad json").expect("corrupt token");
        assert_eq!(
            load_or_create_config(&paths),
            Err("DESKTOP_RUNTIME_TOKEN_INVALID".into())
        );
        let repaired = replace_config_port(&paths, original.port).expect("explicit repair");
        assert_ne!(repaired.api_token, original.api_token);
        assert_eq!(load_or_create_config(&paths).expect("reloaded"), repaired);
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[cfg(unix)]
    #[test]
    fn uses_restrictive_unix_permissions_after_migration_and_rotation() {
        use std::os::unix::fs::PermissionsExt;
        let (root, paths) = fixture();
        ensure_plain_directory(&paths.directory).unwrap();
        fs::write(
            &paths.config,
            r#"{"format":"junban-desktop-runtime","version":1,"port":4822}"#,
        )
        .unwrap();
        load_or_create_config(&paths).expect("config");
        rotate_api_token(&paths).expect("rotation");
        assert_eq!(
            fs::metadata(&paths.directory).unwrap().permissions().mode() & 0o777,
            0o700
        );
        for path in [&paths.config, &paths.token] {
            assert_eq!(
                fs::metadata(path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        fs::remove_dir_all(root).expect("cleanup");
    }
}

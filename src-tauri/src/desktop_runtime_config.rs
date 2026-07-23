use getrandom::fill;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

pub(crate) const DESKTOP_RUNTIME_CONFIG_FORMAT: &str = "junban-desktop-runtime";
pub(crate) const DESKTOP_RUNTIME_CONFIG_VERSION: u8 = 1;
pub(crate) const DEFAULT_DESKTOP_SERVER_PORT: u16 = 4822;
const CONFIG_DIRECTORY: &str = "desktop-runtime";
const CONFIG_FILE: &str = "runtime-config.json";
const CONFIG_TEMP_FILE: &str = "runtime-config.json.tmp";
const CONFIG_MAX_BYTES: u64 = 4096;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PersistedDesktopRuntimeConfig {
    pub(crate) format: String,
    pub(crate) version: u8,
    pub(crate) port: u16,
    pub(crate) api_token: String,
}

#[derive(Clone, Debug)]
pub(crate) struct DesktopRuntimePaths {
    pub(crate) directory: PathBuf,
    pub(crate) config: PathBuf,
    pub(crate) config_temp: PathBuf,
    pub(crate) log_directory: PathBuf,
    pub(crate) log: PathBuf,
}

impl DesktopRuntimePaths {
    pub(crate) fn new(app_data: &Path) -> Self {
        let directory = app_data.join(CONFIG_DIRECTORY);
        Self {
            config: directory.join(CONFIG_FILE),
            config_temp: directory.join(CONFIG_TEMP_FILE),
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

fn validate(
    config: PersistedDesktopRuntimeConfig,
) -> Result<PersistedDesktopRuntimeConfig, String> {
    if config.format != DESKTOP_RUNTIME_CONFIG_FORMAT
        || config.version != DESKTOP_RUNTIME_CONFIG_VERSION
        || config.port == 0
        || config.api_token.len() != 64
        || !config
            .api_token
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return Err("DESKTOP_RUNTIME_CONFIG_INVALID".into());
    }
    Ok(config)
}

fn read_config(path: &Path) -> Result<PersistedDesktopRuntimeConfig, String> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "DESKTOP_RUNTIME_CONFIG_READ_FAILED")?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > CONFIG_MAX_BYTES
    {
        return Err("DESKTOP_RUNTIME_CONFIG_INVALID".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    File::open(path)
        .and_then(|file| file.take(CONFIG_MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|_| "DESKTOP_RUNTIME_CONFIG_READ_FAILED")?;
    if bytes.len() as u64 > CONFIG_MAX_BYTES {
        return Err("DESKTOP_RUNTIME_CONFIG_INVALID".into());
    }
    let config = serde_json::from_slice(&bytes).map_err(|_| "DESKTOP_RUNTIME_CONFIG_INVALID")?;
    validate(config)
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

fn write_config(
    paths: &DesktopRuntimePaths,
    config: &PersistedDesktopRuntimeConfig,
) -> Result<(), String> {
    ensure_plain_directory(&paths.directory)?;
    let bytes = serde_json::to_vec(config).map_err(|_| "DESKTOP_RUNTIME_CONFIG_WRITE_FAILED")?;
    if bytes.len() as u64 > CONFIG_MAX_BYTES {
        return Err("DESKTOP_RUNTIME_CONFIG_INVALID".into());
    }
    if paths.config_temp.exists() {
        fs::remove_file(&paths.config_temp).map_err(|_| "DESKTOP_RUNTIME_CONFIG_WRITE_FAILED")?;
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&paths.config_temp)
        .map_err(|_| "DESKTOP_RUNTIME_CONFIG_WRITE_FAILED")?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "DESKTOP_RUNTIME_CONFIG_SYNC_FAILED")?;
    drop(file);
    atomic_replace(&paths.config_temp, &paths.config)?;
    sync_directory(&paths.directory)
}

pub(crate) fn load_or_create_config(
    paths: &DesktopRuntimePaths,
) -> Result<PersistedDesktopRuntimeConfig, String> {
    ensure_plain_directory(&paths.directory)?;
    match fs::symlink_metadata(&paths.config) {
        Ok(_) => read_config(&paths.config),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let config = PersistedDesktopRuntimeConfig {
                format: DESKTOP_RUNTIME_CONFIG_FORMAT.into(),
                version: DESKTOP_RUNTIME_CONFIG_VERSION,
                port: DEFAULT_DESKTOP_SERVER_PORT,
                api_token: generate_token()?,
            };
            write_config(paths, &config)?;
            Ok(config)
        }
        Err(_) => Err("DESKTOP_RUNTIME_CONFIG_READ_FAILED".into()),
    }
}

pub(crate) fn replace_config_port(
    paths: &DesktopRuntimePaths,
    port: u16,
) -> Result<PersistedDesktopRuntimeConfig, String> {
    if port == 0 {
        return Err("DESKTOP_RUNTIME_PORT_INVALID".into());
    }
    let token = read_config(&paths.config)
        .map(|config| config.api_token)
        .or_else(|_| generate_token())?;
    let config = PersistedDesktopRuntimeConfig {
        format: DESKTOP_RUNTIME_CONFIG_FORMAT.into(),
        version: DESKTOP_RUNTIME_CONFIG_VERSION,
        port,
        api_token: token,
    };
    write_config(paths, &config)?;
    Ok(config)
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
    fn creates_and_reloads_one_256_bit_token() {
        let (root, paths) = fixture();
        let first = load_or_create_config(&paths).expect("create config");
        let second = load_or_create_config(&paths).expect("reload config");
        assert_eq!(first, second);
        assert_eq!(first.api_token.len(), 64);
        assert_eq!(first.port, DEFAULT_DESKTOP_SERVER_PORT);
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
        assert_eq!(load_or_create_config(&paths).expect("reloaded"), reset);
        fs::remove_dir_all(root).expect("cleanup");
    }

    #[cfg(unix)]
    #[test]
    fn uses_restrictive_unix_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let (root, paths) = fixture();
        load_or_create_config(&paths).expect("config");
        assert_eq!(
            fs::metadata(&paths.directory).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            fs::metadata(&paths.config).unwrap().permissions().mode() & 0o777,
            0o600
        );
        fs::remove_dir_all(root).expect("cleanup");
    }
}

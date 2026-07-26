use crate::desktop_runtime_config::{
    ensure_log_directory, DesktopRuntimeLaunchConfig, DesktopRuntimePaths,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub(crate) const DESKTOP_SERVER_PROTOCOL_VERSION: u8 = 2;
const DESKTOP_SERVER_ADMIT_FRAME: &[u8] = b"{\"kind\":\"admit\",\"protocol\":2}\n";
const MANIFEST_MAX_BYTES: u64 = 4 * 1024 * 1024;
const PROTOCOL_MAX_BYTES: usize = 1024;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
const RECOVERY_TIMEOUT: Duration = Duration::from_secs(120);
const RECOVERY_EXIT_TIMEOUT: Duration = Duration::from_secs(5);
// The child owns a 17-second final shutdown deadline (5-second request drain,
// 11-second runtime disposal, plus margin). The parent waits beyond that full
// contract before using force termination.
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(18);
const HTTP_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_START_ATTEMPTS: u8 = 3;
const LOG_MAX_BYTES: u64 = 1024 * 1024;
const LOG_CHUNK_BYTES: usize = 4096;
const DESKTOP_RUNTIME_FAILED_EVENT: &str = "junban://desktop-runtime-failed";

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopRuntimeError {
    pub(crate) code: String,
    pub(crate) message: String,
    pub(crate) log_location: String,
}

impl DesktopRuntimeError {
    pub(crate) fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            log_location: "AppData/desktop-runtime/logs/sidecar.log".into(),
        }
    }
}

impl From<String> for DesktopRuntimeError {
    fn from(code: String) -> Self {
        Self::new(code, "The desktop server could not be started safely")
    }
}

#[derive(Clone, Debug)]
pub(crate) struct VerifiedDesktopArtifact {
    pub(crate) node: PathBuf,
    pub(crate) server: PathBuf,
    pub(crate) frontend: PathBuf,
    pub(crate) plugins: PathBuf,
    pub(crate) sources: PathBuf,
}

#[derive(Clone, Debug)]
pub(crate) struct SidecarLaunchSpec {
    pub(crate) app: AppHandle,
    pub(crate) artifact: VerifiedDesktopArtifact,
    pub(crate) legacy_directory: PathBuf,
    pub(crate) server_directory: PathBuf,
    pub(crate) runtime_paths: DesktopRuntimePaths,
    pub(crate) config: DesktopRuntimeLaunchConfig,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArtifactManifest {
    format: String,
    version: u8,
    target: String,
    node: RuntimeAbi,
    addon: RuntimeAbi,
    app_version: String,
    protocol: u8,
    files: Vec<ArtifactFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeAbi {
    #[serde(default)]
    version: String,
    module_abi: String,
}

#[derive(Debug, Deserialize)]
struct ArtifactFile {
    path: String,
    sha256: String,
    size: u64,
    mode: u32,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum ProtocolMessage {
    Ready {
        protocol: u8,
        #[serde(rename = "buildVersion")]
        build_version: String,
        port: u16,
    },
    Error {
        protocol: u8,
        #[serde(rename = "buildVersion")]
        build_version: String,
        code: String,
    },
    #[serde(rename = "recovery-complete")]
    RecoveryComplete {
        protocol: u8,
        #[serde(rename = "buildVersion")]
        build_version: String,
    },
}

#[cfg(windows)]
struct PlatformContainment {
    _job: std::os::windows::io::OwnedHandle,
}

#[cfg(not(windows))]
struct PlatformContainment;

#[cfg(windows)]
fn contain_child(child: &Child) -> Result<PlatformContainment, DesktopRuntimeError> {
    use std::mem::size_of;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    // SAFETY: null security/name pointers request an unnamed same-user job;
    // the initialized structure and child process handle remain live for each call.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_CONTAINMENT_FAILED",
                "The desktop server containment job could not be created",
            ));
        }
        let mut information = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        information.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&information as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
            || AssignProcessToJobObject(job, child.as_raw_handle().cast()) == 0
        {
            CloseHandle(job);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_CONTAINMENT_FAILED",
                "The desktop server could not be assigned to parent-lifetime containment",
            ));
        }
        // SAFETY: CreateJobObjectW returned this unique non-null handle. The
        // successful assignment above is the final pre-transfer operation, so
        // PlatformContainment becomes its sole owner and closes it on drop.
        Ok(PlatformContainment {
            _job: OwnedHandle::from_raw_handle(job),
        })
    }
}

#[cfg(not(windows))]
fn contain_child(_child: &Child) -> Result<PlatformContainment, DesktopRuntimeError> {
    Ok(PlatformContainment)
}

struct RunningChild {
    child: Child,
    stdin: ChildStdin,
    started_at: Instant,
    _containment: PlatformContainment,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ManagerPhase {
    Starting,
    Running,
    Failed,
    Stopping,
    Stopped,
}

struct ManagerInner {
    phase: ManagerPhase,
    child: Option<RunningChild>,
    spec: Option<SidecarLaunchSpec>,
    intentional_stop: bool,
    crash_restarts: u8,
    last_error: Option<DesktopRuntimeError>,
}

pub(crate) struct DesktopSidecarManager {
    inner: Mutex<ManagerInner>,
    phase_changed: Condvar,
    monitor_started: AtomicBool,
}

impl Default for DesktopSidecarManager {
    fn default() -> Self {
        Self {
            inner: Mutex::new(ManagerInner {
                phase: ManagerPhase::Stopped,
                child: None,
                spec: None,
                intentional_stop: false,
                crash_restarts: 0,
                last_error: None,
            }),
            phase_changed: Condvar::new(),
            monitor_started: AtomicBool::new(false),
        }
    }
}

fn manifest_relative(value: &str) -> Result<PathBuf, DesktopRuntimeError> {
    let path = Path::new(value);
    if path.as_os_str().is_empty()
        || path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_ARTIFACT_INVALID",
            "The desktop server artifact contains an unsafe file entry",
        ));
    }
    Ok(path.to_path_buf())
}

fn sha256_file(path: &Path) -> Result<String, DesktopRuntimeError> {
    let mut file = File::open(path).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_ARTIFACT_INVALID",
            "A desktop server artifact file is missing",
        )
    })?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 1024 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "A desktop server artifact file could not be verified",
            )
        })?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn collect_files(
    root: &Path,
    current: &Path,
    result: &mut BTreeSet<String>,
) -> Result<(), DesktopRuntimeError> {
    for entry in fs::read_dir(current).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_ARTIFACT_INVALID",
            "Desktop server resources are missing",
        )
    })? {
        let entry = entry.map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "Desktop server resources could not be inspected",
            )
        })?;
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "Desktop server resources could not be inspected",
            )
        })?;
        if metadata.file_type().is_symlink() {
            return Err(DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "Desktop server resources contain a forbidden link",
            ));
        }
        if metadata.is_dir() {
            collect_files(root, &path, result)?;
        } else if metadata.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|_| {
                    DesktopRuntimeError::new(
                        "DESKTOP_ARTIFACT_INVALID",
                        "Desktop server resources escaped their bundle",
                    )
                })?
                .to_string_lossy()
                .replace('\\', "/");
            if relative != "manifest.json" {
                result.insert(relative);
            }
        } else {
            return Err(DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "Desktop server resources contain an unsupported entry",
            ));
        }
    }
    Ok(())
}

pub(crate) fn verify_desktop_artifact(
    app: &AppHandle,
) -> Result<VerifiedDesktopArtifact, DesktopRuntimeError> {
    let root = app
        .path()
        .resource_dir()
        .map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_MISSING",
                "The packaged desktop server resource directory is unavailable",
            )
        })?
        .join("resources")
        .join("desktop-server")
        .join("artifact");
    let manifest_path = root.join("manifest.json");
    let metadata = fs::symlink_metadata(&manifest_path).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_ARTIFACT_MISSING",
            "The packaged desktop server manifest is missing",
        )
    })?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > MANIFEST_MAX_BYTES
    {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_ARTIFACT_INVALID",
            "The packaged desktop server manifest is invalid",
        ));
    }
    let manifest: ArtifactManifest =
        serde_json::from_slice(&fs::read(&manifest_path).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "The packaged desktop server manifest could not be read",
            )
        })?)
        .map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "The packaged desktop server manifest could not be parsed",
            )
        })?;
    if manifest.format != "junban-desktop-server-artifact"
        || manifest.version != 1
        || manifest.target != env!("TAURI_ENV_TARGET_TRIPLE")
        || manifest.app_version != env!("CARGO_PKG_VERSION")
        || manifest.protocol != DESKTOP_SERVER_PROTOCOL_VERSION
        || manifest.node.module_abi != "127"
        || manifest.addon.module_abi != manifest.node.module_abi
        || !manifest.node.version.starts_with("22.")
    {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_ARTIFACT_INCOMPATIBLE",
            "The packaged desktop server does not match this Junban build",
        ));
    }

    let mut listed = BTreeSet::new();
    let mut modes = BTreeMap::new();
    for entry in &manifest.files {
        let relative = manifest_relative(&entry.path)?;
        if !listed.insert(entry.path.clone()) || entry.sha256.len() != 64 {
            return Err(DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "The packaged desktop server manifest contains duplicate or malformed entries",
            ));
        }
        let absolute = root.join(relative);
        let metadata = fs::symlink_metadata(&absolute).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "A packaged desktop server file is missing",
            )
        })?;
        if !metadata.is_file()
            || metadata.file_type().is_symlink()
            || metadata.len() != entry.size
            || sha256_file(&absolute)? != entry.sha256
        {
            return Err(DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "A packaged desktop server file failed verification",
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if metadata.permissions().mode() & 0o002 != 0 {
                return Err(DesktopRuntimeError::new(
                    "DESKTOP_ARTIFACT_INVALID",
                    "A packaged desktop server file is world-writable",
                ));
            }
        }
        modes.insert(entry.path.clone(), entry.mode);
    }
    let mut actual = BTreeSet::new();
    collect_files(&root, &root, &mut actual)?;
    if actual != listed {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_ARTIFACT_INVALID",
            "The packaged desktop server contains missing or unexpected files",
        ));
    }

    let executable = listed
        .iter()
        .find(|entry| entry.starts_with("bin/junban-desktop-server-"))
        .ok_or_else(|| {
            DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "The packaged Node runtime is missing",
            )
        })?;
    for required in [
        executable.as_str(),
        "resources/desktop-server/server.mjs",
        "resources/desktop-server/frontend/index.html",
        "resources/desktop-server/sources.json",
    ] {
        if !listed.contains(required) {
            return Err(DesktopRuntimeError::new(
                "DESKTOP_ARTIFACT_INVALID",
                "The packaged desktop server is incomplete",
            ));
        }
    }
    if modes.get(executable).copied() != Some(0o755) {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_ARTIFACT_INVALID",
            "The packaged Node runtime is not executable",
        ));
    }

    let resources = root.join("resources").join("desktop-server");
    Ok(VerifiedDesktopArtifact {
        node: root.join(executable),
        server: resources.join("server.mjs"),
        frontend: resources.join("frontend"),
        plugins: resources.join("plugins"),
        sources: resources.join("sources.json"),
    })
}

struct RotatingLog {
    path: PathBuf,
}

impl RotatingLog {
    fn event(&mut self, stream: &str, byte_count: usize) {
        let _ = self.write_line(&format!("sidecar {stream} redacted bytes={byte_count}"));
    }

    fn state(&mut self, code: &str) {
        let _ = self.write_line(&format!("sidecar state code={code}"));
    }

    fn write_line(&mut self, line: &str) -> Result<(), String> {
        if let Ok(metadata) = fs::metadata(&self.path) {
            if metadata.len() >= LOG_MAX_BYTES {
                let rotated = self.path.with_extension("log.1");
                let _ = fs::remove_file(&rotated);
                fs::rename(&self.path, rotated).map_err(|_| "DESKTOP_LOG_ROTATE_FAILED")?;
            }
        }
        let mut options = OpenOptions::new();
        options.append(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&self.path)
            .map_err(|_| "DESKTOP_LOG_WRITE_FAILED")?;
        // Child text is never copied: it may contain task content, paths, or credentials.
        writeln!(file, "{line}").map_err(|_| "DESKTOP_LOG_WRITE_FAILED")?;
        Ok(())
    }
}

fn log_state(paths: &DesktopRuntimePaths, code: &str) {
    if ensure_log_directory(paths).is_err() {
        return;
    }
    RotatingLog {
        path: paths.log.clone(),
    }
    .state(code);
}

fn drain_redacted<R: Read + Send + 'static>(
    mut input: R,
    log: Arc<Mutex<RotatingLog>>,
    stream: &'static str,
) {
    thread::spawn(move || {
        let mut buffer = [0_u8; LOG_CHUNK_BYTES];
        loop {
            match input.read(&mut buffer) {
                Ok(0) | Err(_) => return,
                Ok(count) => {
                    if let Ok(mut log) = log.lock() {
                        log.event(stream, count);
                    }
                }
            }
        }
    });
}

fn read_protocol_line<R: Read>(input: &mut R) -> Result<String, DesktopRuntimeError> {
    let mut bytes = Vec::new();
    let mut byte = [0_u8; 1];
    loop {
        let count = input.read(&mut byte).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_PROTOCOL_INVALID",
                "The desktop server readiness channel closed unexpectedly",
            )
        })?;
        if count == 0 {
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_EXITED",
                "The desktop server exited before readiness",
            ));
        }
        if byte[0] == b'\n' {
            break;
        }
        bytes.push(byte[0]);
        if bytes.len() > PROTOCOL_MAX_BYTES {
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_PROTOCOL_TOO_LARGE",
                "The desktop server readiness message was oversized",
            ));
        }
    }
    String::from_utf8(bytes).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_SIDECAR_PROTOCOL_INVALID",
            "The desktop server readiness message was not UTF-8",
        )
    })
}

fn port_is_available(port: u16) -> bool {
    TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port)).is_ok()
}

fn http_probe(port: u16, path: &str, token: Option<&str>) -> Result<(), DesktopRuntimeError> {
    let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
    let mut stream = TcpStream::connect_timeout(&address.into(), HTTP_TIMEOUT).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_SIDECAR_HEALTH_FAILED",
            "The desktop server did not accept a loopback health check",
        )
    })?;
    stream.set_read_timeout(Some(HTTP_TIMEOUT)).ok();
    stream.set_write_timeout(Some(HTTP_TIMEOUT)).ok();
    let authorization = token
        .map(|value| format!("Authorization: Bearer {value}\r\n"))
        .unwrap_or_default();
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{authorization}Connection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_SIDECAR_HEALTH_FAILED",
            "The desktop server health check could not be sent",
        )
    })?;
    let mut response = Vec::new();
    stream
        .take(64 * 1024)
        .read_to_end(&mut response)
        .map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_HEALTH_FAILED",
                "The desktop server health response could not be read",
            )
        })?;
    if !response.starts_with(b"HTTP/1.1 200 ") {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_SIDECAR_HEALTH_FAILED",
            "The desktop server health response was not successful",
        ));
    }
    Ok(())
}

fn allowed_api_hosts(config: &DesktopRuntimeLaunchConfig) -> String {
    let mut hosts = vec!["127.0.0.1", "localhost", "tauri.localhost"];
    if config.hosted_access {
        hosts.extend(config.hostnames.iter().map(String::as_str));
    }
    hosts.join(",")
}

fn serve_frontend(config: &DesktopRuntimeLaunchConfig) -> &'static str {
    if config.hosted_access {
        "true"
    } else {
        "false"
    }
}

fn allowed_api_origins(config: &DesktopRuntimeLaunchConfig) -> String {
    let mut origins = vec![
        "tauri://localhost".to_string(),
        "http://tauri.localhost".to_string(),
        "https://tauri.localhost".to_string(),
    ];
    if config.hosted_access {
        origins.extend(
            config
                .hostnames
                .iter()
                .map(|hostname| format!("https://{hostname}")),
        );
    }
    origins.join(",")
}

fn command_for(spec: &SidecarLaunchSpec) -> Command {
    let mut command = Command::new(&spec.artifact.node);
    let resources = spec
        .artifact
        .server
        .parent()
        .expect("server resource parent");
    let database = spec.server_directory.join("junban.db");
    command
        .arg(&spec.artifact.server)
        .current_dir(resources)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for name in [
        "NODE_OPTIONS",
        "NODE_PATH",
        "JUNBAN_PROFILE",
        "DB_PATH",
        "STORAGE_MODE",
        "MARKDOWN_PATH",
        "PORT",
        "API_HOST",
        "API_PORT",
        "API_ALLOWED_ORIGINS",
        "API_ALLOWED_HOSTS",
        "API_TOKEN",
        "API_SERVE_FRONTEND",
        "FRONTEND_DIST_PATH",
        "PLUGIN_DIR",
        "PLUGIN_REGISTRY_URL",
        "JUNBAN_DESKTOP_SIDECAR",
        "JUNBAN_DESKTOP_SIDECAR_PROTOCOL",
        "JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION",
        "JUNBAN_DESKTOP_SIDECAR_OPERATION",
        "JUNBAN_DESKTOP_RUNTIME_HOSTED_ACCESS",
        "JUNBAN_DESKTOP_RUNTIME_HOSTNAMES",
        "JUNBAN_DESKTOP_RUNTIME_CONFIG_GENERATION",
        "JUNBAN_DESKTOP_LEGACY_DB_DIR",
        "JUNBAN_DESKTOP_SERVER_DB_DIR",
        "JUNBAN_DESKTOP_OWNER_LOCK",
    ] {
        command.env_remove(name);
    }
    command.envs([
        ("JUNBAN_DESKTOP_SIDECAR", "1".into()),
        (
            "JUNBAN_DESKTOP_SIDECAR_PROTOCOL",
            DESKTOP_SERVER_PROTOCOL_VERSION.to_string(),
        ),
        (
            "JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION",
            env!("CARGO_PKG_VERSION").to_string(),
        ),
        ("JUNBAN_PROFILE", "daily".into()),
        ("DB_PATH", database.to_string_lossy().into_owned()),
        ("STORAGE_MODE", "sqlite".into()),
        (
            "MARKDOWN_PATH",
            spec.server_directory
                .join("markdown-unused")
                .to_string_lossy()
                .into_owned(),
        ),
        ("API_HOST", "127.0.0.1".into()),
        ("API_PORT", spec.config.port.to_string()),
        ("API_ALLOWED_ORIGINS", allowed_api_origins(&spec.config)),
        ("API_ALLOWED_HOSTS", allowed_api_hosts(&spec.config)),
        ("API_TOKEN", spec.config.api_token.clone()),
        ("API_SERVE_FRONTEND", serve_frontend(&spec.config).into()),
        (
            "JUNBAN_DESKTOP_RUNTIME_HOSTED_ACCESS",
            spec.config.hosted_access.to_string(),
        ),
        (
            "JUNBAN_DESKTOP_RUNTIME_HOSTNAMES",
            spec.config.hostnames.join(","),
        ),
        (
            "JUNBAN_DESKTOP_RUNTIME_CONFIG_GENERATION",
            spec.config.config_generation.to_string(),
        ),
        (
            "FRONTEND_DIST_PATH",
            spec.artifact.frontend.to_string_lossy().into_owned(),
        ),
        (
            "PLUGIN_DIR",
            spec.artifact.plugins.to_string_lossy().into_owned(),
        ),
        (
            "PLUGIN_REGISTRY_URL",
            spec.artifact.sources.to_string_lossy().into_owned(),
        ),
        (
            "JUNBAN_DESKTOP_LEGACY_DB_DIR",
            spec.legacy_directory.to_string_lossy().into_owned(),
        ),
        (
            "JUNBAN_DESKTOP_SERVER_DB_DIR",
            spec.server_directory.to_string_lossy().into_owned(),
        ),
        (
            "JUNBAN_DESKTOP_OWNER_LOCK",
            spec.server_directory
                .join("owner.lock")
                .to_string_lossy()
                .into_owned(),
        ),
    ]);
    #[cfg(target_os = "linux")]
    {
        use std::io;
        use std::os::unix::process::CommandExt;
        // SAFETY: this closure performs only async-signal-safe libc calls and
        // constructs an io::Error before exec. It installs containment before
        // bundled Node can touch storage and closes the parent-death race by
        // checking whether reparenting already occurred.
        unsafe {
            command.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                    return Err(io::Error::last_os_error());
                }
                if libc::getppid() == 1 {
                    return Err(io::Error::new(
                        io::ErrorKind::BrokenPipe,
                        "desktop parent exited before child exec",
                    ));
                }
                Ok(())
            });
        }
    }
    command
}

fn recovery_command_for(spec: &SidecarLaunchSpec) -> Command {
    let mut command = command_for(spec);
    for name in [
        "MARKDOWN_PATH",
        "API_HOST",
        "API_PORT",
        "API_ALLOWED_ORIGINS",
        "API_ALLOWED_HOSTS",
        "API_TOKEN",
        "API_SERVE_FRONTEND",
        "FRONTEND_DIST_PATH",
        "PLUGIN_DIR",
        "PLUGIN_REGISTRY_URL",
    ] {
        command.env_remove(name);
    }
    command.env("JUNBAN_DESKTOP_SIDECAR_OPERATION", "recover-pre-cutover");
    command
}

fn terminate_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn write_admission<W: Write>(output: &mut W) -> std::io::Result<()> {
    output.write_all(DESKTOP_SERVER_ADMIT_FRAME)?;
    output.flush()
}

fn launch_once(spec: &SidecarLaunchSpec) -> Result<RunningChild, DesktopRuntimeError> {
    if !port_is_available(spec.config.port) {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_PORT_OCCUPIED",
            "The configured desktop server port is already in use",
        ));
    }
    ensure_log_directory(&spec.runtime_paths).map_err(DesktopRuntimeError::from)?;
    let log = Arc::new(Mutex::new(RotatingLog {
        path: spec.runtime_paths.log.clone(),
    }));
    let mut child = command_for(spec).spawn().map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_SIDECAR_SPAWN_FAILED",
            "The packaged desktop server process could not be created",
        )
    })?;
    let containment = match contain_child(&child) {
        Ok(containment) => containment,
        Err(error) => {
            terminate_child(&mut child);
            return Err(error);
        }
    };
    let mut stdin = match child.stdin.take() {
        Some(stdin) => stdin,
        None => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_SPAWN_FAILED",
                "The desktop server parent-liveness pipe is unavailable",
            ));
        }
    };
    let mut stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_SPAWN_FAILED",
                "The desktop server readiness pipe is unavailable",
            ));
        }
    };
    let stderr = match child.stderr.take() {
        Some(stderr) => stderr,
        None => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_SPAWN_FAILED",
                "The desktop server diagnostic pipe is unavailable",
            ));
        }
    };
    drain_redacted(stderr, log.clone(), "stderr");
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let stdout_log = log.clone();
    thread::spawn(move || {
        let line = read_protocol_line(&mut stdout);
        let _ = sender.send(line);
        drain_redacted(stdout, stdout_log, "unexpected-stdout");
    });
    if write_admission(&mut stdin).is_err() {
        terminate_child(&mut child);
        return Err(DesktopRuntimeError::new(
            "DESKTOP_SIDECAR_ADMISSION_FAILED",
            "The contained desktop server could not be admitted",
        ));
    }
    let line = match receiver.recv_timeout(STARTUP_TIMEOUT) {
        Ok(Ok(line)) => line,
        Ok(Err(error)) => {
            terminate_child(&mut child);
            return Err(error);
        }
        Err(_) => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_STARTUP_TIMEOUT",
                "The desktop server did not report readiness in time",
            ));
        }
    };
    let message: ProtocolMessage = match serde_json::from_str(&line) {
        Ok(message) => message,
        Err(_) => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_PROTOCOL_INVALID",
                "The desktop server returned an invalid readiness message",
            ));
        }
    };
    match message {
        ProtocolMessage::Ready {
            protocol,
            build_version,
            port,
        } if protocol == DESKTOP_SERVER_PROTOCOL_VERSION
            && build_version == env!("CARGO_PKG_VERSION")
            && port == spec.config.port => {}
        ProtocolMessage::Error {
            protocol,
            build_version,
            code,
        } => {
            terminate_child(&mut child);
            let compatible = protocol == DESKTOP_SERVER_PROTOCOL_VERSION
                && build_version == env!("CARGO_PKG_VERSION");
            let known_code = [
                "PROTOCOL_MISMATCH",
                "BUILD_VERSION_MISMATCH",
                "CONTROL_INVALID",
                "CONTROL_TOO_LARGE",
                "OWNER_ACTIVE",
                "RECOVERY_FAILED",
                "RECOVERY_ROLLED_BACK",
                "STORAGE_AUTHORITY_FAILED",
                "STARTUP_FAILED",
            ]
            .contains(&code.as_str());
            return Err(DesktopRuntimeError::new(
                if compatible && known_code {
                    format!("DESKTOP_SIDECAR_{code}")
                } else {
                    "DESKTOP_SIDECAR_INCOMPATIBLE".into()
                },
                "The desktop server rejected its startup contract",
            ));
        }
        _ => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_SIDECAR_INCOMPATIBLE",
                "The desktop server readiness contract does not match this application",
            ));
        }
    }
    if let Err(error) = http_probe(spec.config.port, "/api/health", None).and_then(|_| {
        http_probe(
            spec.config.port,
            "/api/settings/storage",
            Some(&spec.config.api_token),
        )
    }) {
        terminate_child(&mut child);
        return Err(error);
    }
    Ok(RunningChild {
        child,
        stdin,
        started_at: Instant::now(),
        _containment: containment,
    })
}

pub(crate) fn recover_pre_cutover_backup(
    spec: &SidecarLaunchSpec,
) -> Result<(), DesktopRuntimeError> {
    ensure_log_directory(&spec.runtime_paths).map_err(DesktopRuntimeError::from)?;
    let log = Arc::new(Mutex::new(RotatingLog {
        path: spec.runtime_paths.log.clone(),
    }));
    let mut child = recovery_command_for(spec).spawn().map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_SPAWN_FAILED",
            "The packaged recovery process could not be created",
        )
    })?;
    let _containment = match contain_child(&child) {
        Ok(containment) => containment,
        Err(error) => {
            terminate_child(&mut child);
            return Err(error);
        }
    };
    let mut stdin = match child.stdin.take() {
        Some(stdin) => stdin,
        None => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_SPAWN_FAILED",
                "The recovery parent-liveness pipe is unavailable",
            ));
        }
    };
    let mut stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_SPAWN_FAILED",
                "The recovery protocol pipe is unavailable",
            ));
        }
    };
    let stderr = match child.stderr.take() {
        Some(stderr) => stderr,
        None => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_SPAWN_FAILED",
                "The recovery diagnostic pipe is unavailable",
            ));
        }
    };
    drain_redacted(stderr, log.clone(), "recovery-stderr");
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let stdout_log = log.clone();
    thread::spawn(move || {
        let line = read_protocol_line(&mut stdout);
        let _ = sender.send(line);
        drain_redacted(stdout, stdout_log, "unexpected-recovery-stdout");
    });
    if write_admission(&mut stdin).is_err() {
        terminate_child(&mut child);
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_ADMISSION_FAILED",
            "The contained recovery process could not be admitted",
        ));
    }
    let line = match receiver.recv_timeout(RECOVERY_TIMEOUT) {
        Ok(Ok(line)) => line,
        Ok(Err(error)) => {
            terminate_child(&mut child);
            return Err(error);
        }
        Err(_) => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_TIMEOUT",
                "The packaged recovery operation did not finish in time",
            ));
        }
    };
    let message: ProtocolMessage = match serde_json::from_str(&line) {
        Ok(message) => message,
        Err(_) => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_PROTOCOL_INVALID",
                "The recovery process returned an invalid bounded response",
            ));
        }
    };
    match message {
        ProtocolMessage::RecoveryComplete {
            protocol,
            build_version,
        } if protocol == DESKTOP_SERVER_PROTOCOL_VERSION
            && build_version == env!("CARGO_PKG_VERSION") => {}
        ProtocolMessage::Error {
            protocol,
            build_version,
            code,
        } => {
            terminate_child(&mut child);
            if protocol != DESKTOP_SERVER_PROTOCOL_VERSION
                || build_version != env!("CARGO_PKG_VERSION")
            {
                return Err(DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_INCOMPATIBLE",
                    "The recovery process does not match this application",
                ));
            }
            return Err(match code.as_str() {
                "OWNER_ACTIVE" => DesktopRuntimeError::new(
                    "OWNER_ACTIVE",
                    "Another Junban process owns the desktop database",
                ),
                "RECOVERY_ROLLED_BACK" => DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_ROLLED_BACK",
                    "Interrupted recovery restored the archived database generation and stopped",
                ),
                "RECOVERY_FAILED" => DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_FAILED",
                    "The packaged recovery operation could not be completed safely",
                ),
                _ => DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_INCOMPATIBLE",
                    "The recovery process rejected its exact operation contract",
                ),
            });
        }
        _ => {
            terminate_child(&mut child);
            return Err(DesktopRuntimeError::new(
                "DESKTOP_RECOVERY_INCOMPATIBLE",
                "The recovery process returned the wrong operation response",
            ));
        }
    }

    drop(stdin);
    let deadline = Instant::now() + RECOVERY_EXIT_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) | Err(_) => {
                return Err(DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_EXIT_FAILED",
                    "The recovery process did not exit successfully",
                ));
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(25)),
            Ok(None) => {
                terminate_child(&mut child);
                return Err(DesktopRuntimeError::new(
                    "DESKTOP_RECOVERY_EXIT_TIMEOUT",
                    "The recovery process did not close after completion",
                ));
            }
        }
    }
    Ok(())
}

fn launch_with_retry(spec: &SidecarLaunchSpec) -> Result<RunningChild, DesktopRuntimeError> {
    let mut last_error = None;
    for attempt in 0..MAX_START_ATTEMPTS {
        match launch_once(spec) {
            Ok(child) => return Ok(child),
            Err(error) if error.code == "DESKTOP_PORT_OCCUPIED" => return Err(error),
            Err(error) => {
                last_error = Some(error);
                if attempt + 1 < MAX_START_ATTEMPTS {
                    thread::sleep(Duration::from_millis(100 * (1_u64 << attempt)));
                }
            }
        }
    }
    Err(last_error.unwrap_or_else(|| {
        DesktopRuntimeError::new(
            "DESKTOP_SIDECAR_STARTUP_FAILED",
            "The desktop server could not be started",
        )
    }))
}

fn state_error() -> DesktopRuntimeError {
    DesktopRuntimeError::new(
        "DESKTOP_SIDECAR_STATE_INVALID",
        "The desktop server process state is unavailable",
    )
}

fn same_launch_contract(left: &SidecarLaunchSpec, right: &SidecarLaunchSpec) -> bool {
    left.artifact.node == right.artifact.node
        && left.artifact.server == right.artifact.server
        && left.legacy_directory == right.legacy_directory
        && left.server_directory == right.server_directory
        && left.runtime_paths.directory == right.runtime_paths.directory
        && left.config == right.config
}

fn report_runtime_failure(spec: &SidecarLaunchSpec, error: &DesktopRuntimeError) {
    log_state(&spec.runtime_paths, &error.code);
    let _ = spec
        .app
        .emit_to("main", DESKTOP_RUNTIME_FAILED_EVENT, error.clone());
}

impl DesktopSidecarManager {
    pub(crate) fn ensure_started(
        self: &Arc<Self>,
        spec: SidecarLaunchSpec,
    ) -> Result<(), DesktopRuntimeError> {
        let mut joined_transition = false;
        loop {
            let mut inner = self.inner.lock().map_err(|_| state_error())?;
            if joined_transition && inner.intentional_stop && inner.phase == ManagerPhase::Stopped {
                return Err(DesktopRuntimeError::new(
                    "DESKTOP_SIDECAR_START_INTERRUPTED",
                    "Desktop server startup was cancelled by application shutdown",
                ));
            }
            match inner.phase {
                ManagerPhase::Starting | ManagerPhase::Stopping => {
                    joined_transition = true;
                    inner = self.phase_changed.wait(inner).map_err(|_| state_error())?;
                    drop(inner);
                    continue;
                }
                ManagerPhase::Running => {
                    let alive = inner
                        .child
                        .as_mut()
                        .is_some_and(|running| matches!(running.child.try_wait(), Ok(None)));
                    if alive {
                        if inner
                            .spec
                            .as_ref()
                            .is_some_and(|active| same_launch_contract(active, &spec))
                        {
                            return Ok(());
                        }
                        return Err(DesktopRuntimeError::new(
                            "DESKTOP_RUNTIME_CONFIG_CHANGED",
                            "The active desktop server does not match the requested runtime configuration",
                        ));
                    }
                    inner.child = None;
                    inner.phase = ManagerPhase::Stopped;
                }
                ManagerPhase::Failed if joined_transition => {
                    return Err(inner.last_error.clone().unwrap_or_else(state_error));
                }
                ManagerPhase::Failed | ManagerPhase::Stopped => {}
            }

            inner.phase = ManagerPhase::Starting;
            inner.intentional_stop = false;
            inner.crash_restarts = 0;
            inner.spec = Some(spec.clone());
            drop(inner);

            let launched = launch_with_retry(&spec);
            let mut inner = self.inner.lock().map_err(|_| state_error())?;
            let mut failure_to_report = None;
            let result = if inner.intentional_stop {
                if let Ok(mut child) = launched {
                    terminate_child(&mut child.child);
                }
                inner.child = None;
                inner.phase = ManagerPhase::Stopped;
                Err(DesktopRuntimeError::new(
                    "DESKTOP_SIDECAR_START_INTERRUPTED",
                    "Desktop server startup was cancelled by application shutdown",
                ))
            } else {
                match launched {
                    Ok(child) => {
                        inner.child = Some(child);
                        inner.phase = ManagerPhase::Running;
                        inner.last_error = None;
                        Ok(())
                    }
                    Err(error) => {
                        inner.child = None;
                        inner.phase = ManagerPhase::Failed;
                        inner.last_error = Some(error.clone());
                        failure_to_report = Some(error.clone());
                        Err(error)
                    }
                }
            };
            self.phase_changed.notify_all();
            drop(inner);
            if let Some(error) = failure_to_report {
                report_runtime_failure(&spec, &error);
            }
            if result.is_ok() {
                self.start_monitor();
            }
            return result;
        }
    }

    fn start_monitor(self: &Arc<Self>) {
        if self.monitor_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let weak = Arc::downgrade(self);
        thread::spawn(move || monitor_loop(weak));
    }

    pub(crate) fn stop(&self) -> Result<(), DesktopRuntimeError> {
        let mut inner = self.inner.lock().map_err(|_| state_error())?;
        inner.intentional_stop = true;
        while matches!(inner.phase, ManagerPhase::Starting | ManagerPhase::Stopping) {
            inner = self.phase_changed.wait(inner).map_err(|_| state_error())?;
        }
        let Some(mut running) = inner.child.take() else {
            inner.phase = ManagerPhase::Stopped;
            inner.spec = None;
            inner.last_error = None;
            self.phase_changed.notify_all();
            return Ok(());
        };
        inner.phase = ManagerPhase::Stopping;
        drop(inner);

        let message = format!(
            "{{\"kind\":\"shutdown\",\"protocol\":{}}}\n",
            DESKTOP_SERVER_PROTOCOL_VERSION
        );
        let _ = running.stdin.write_all(message.as_bytes());
        let _ = running.stdin.flush();
        drop(running.stdin);
        let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
        let mut exited = false;
        while Instant::now() < deadline {
            match running.child.try_wait() {
                Ok(Some(_)) => {
                    exited = true;
                    break;
                }
                Ok(None) => thread::sleep(Duration::from_millis(25)),
                Err(_) => break,
            }
        }
        if !exited {
            terminate_child(&mut running.child);
        }

        let mut inner = self.inner.lock().map_err(|_| state_error())?;
        inner.phase = ManagerPhase::Stopped;
        inner.spec = None;
        inner.last_error = None;
        self.phase_changed.notify_all();
        Ok(())
    }

    #[cfg(test)]
    fn snapshot(&self) -> (ManagerPhase, bool) {
        let inner = self.inner.lock().unwrap();
        (inner.phase, inner.child.is_some())
    }
}

fn monitor_loop(manager: Weak<DesktopSidecarManager>) {
    loop {
        thread::sleep(Duration::from_millis(250));
        let Some(manager) = manager.upgrade() else {
            return;
        };
        let restart = {
            let Ok(mut inner) = manager.inner.lock() else {
                return;
            };
            if inner.phase != ManagerPhase::Running {
                continue;
            }
            let Some(running) = inner.child.as_mut() else {
                inner.phase = ManagerPhase::Failed;
                inner.last_error = Some(state_error());
                manager.phase_changed.notify_all();
                continue;
            };
            let exited = !matches!(running.child.try_wait(), Ok(None));
            if !exited {
                continue;
            }
            let stable = running.started_at.elapsed() >= Duration::from_secs(30);
            inner.child = None;
            if stable {
                inner.crash_restarts = 0;
            }
            if inner.intentional_stop {
                inner.phase = ManagerPhase::Stopped;
                manager.phase_changed.notify_all();
                None
            } else if inner.crash_restarts >= MAX_START_ATTEMPTS {
                let error = DesktopRuntimeError::new(
                    "DESKTOP_SIDECAR_CRASHED",
                    "The desktop server repeatedly stopped unexpectedly",
                );
                inner.phase = ManagerPhase::Failed;
                inner.last_error = Some(error.clone());
                let spec = inner.spec.clone();
                manager.phase_changed.notify_all();
                spec.map(|spec| (spec, 0, Some(error)))
            } else {
                inner.crash_restarts += 1;
                inner.phase = ManagerPhase::Starting;
                let attempt = inner.crash_restarts;
                inner.spec.clone().map(|spec| (spec, attempt, None))
            }
        };
        let Some((spec, attempt, terminal_error)) = restart else {
            continue;
        };
        if let Some(error) = terminal_error {
            report_runtime_failure(&spec, &error);
            continue;
        }
        thread::sleep(Duration::from_millis(
            100 * (1_u64 << u32::from(attempt.saturating_sub(1))),
        ));
        let launched = launch_with_retry(&spec);
        let Ok(mut inner) = manager.inner.lock() else {
            return;
        };
        if inner.intentional_stop {
            if let Ok(mut child) = launched {
                terminate_child(&mut child.child);
            }
            inner.phase = ManagerPhase::Stopped;
            inner.child = None;
            inner.spec = None;
            inner.last_error = None;
            manager.phase_changed.notify_all();
            continue;
        }
        let failure_to_report = match launched {
            Ok(child) => {
                inner.child = Some(child);
                inner.phase = ManagerPhase::Running;
                inner.last_error = None;
                None
            }
            Err(error) => {
                inner.child = None;
                inner.phase = ManagerPhase::Failed;
                inner.last_error = Some(error.clone());
                Some(error)
            }
        };
        manager.phase_changed.notify_all();
        drop(inner);
        if let Some(error) = failure_to_report {
            report_runtime_failure(&spec, &error);
        }
    }
}

fn ensure_owned_directory(path: &Path) -> Result<(), DesktopRuntimeError> {
    fs::create_dir_all(path).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_APP_DATA_UNAVAILABLE",
            "The desktop server data directory could not be created",
        )
    })?;
    let metadata = fs::symlink_metadata(path).map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_APP_DATA_UNAVAILABLE",
            "The desktop server data directory could not be inspected",
        )
    })?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_APP_DATA_PATH_INVALID",
            "The desktop server data namespace contains an unsafe entry",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_APP_DATA_UNAVAILABLE",
                "The desktop server data directory permissions could not be restricted",
            )
        })?;
    }
    Ok(())
}

pub(crate) fn launch_spec(
    app: &AppHandle,
    artifact: VerifiedDesktopArtifact,
    config: DesktopRuntimeLaunchConfig,
    runtime_paths: DesktopRuntimePaths,
) -> Result<SidecarLaunchSpec, DesktopRuntimeError> {
    let app_data = app.path().app_data_dir().map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_APP_DATA_UNAVAILABLE",
            "The desktop application data directory is unavailable",
        )
    })?;
    let legacy_directory = app_data.join("ASF Junban");
    let server_directory = legacy_directory.join("server");
    ensure_owned_directory(&app_data)?;
    ensure_owned_directory(&legacy_directory)?;
    ensure_owned_directory(&server_directory)?;
    Ok(SidecarLaunchSpec {
        app: app.clone(),
        artifact,
        legacy_directory,
        server_directory,
        runtime_paths,
        config,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_parser_rejects_unknown_fields_and_mismatches() {
        let ready: ProtocolMessage = serde_json::from_str(
            r#"{"kind":"ready","protocol":2,"buildVersion":"1.0.19","port":4822}"#,
        )
        .expect("ready");
        assert!(matches!(ready, ProtocolMessage::Ready { port: 4822, .. }));
        let recovered: ProtocolMessage = serde_json::from_str(
            r#"{"kind":"recovery-complete","protocol":2,"buildVersion":"1.0.19"}"#,
        )
        .expect("recovery complete");
        assert!(matches!(
            recovered,
            ProtocolMessage::RecoveryComplete { .. }
        ));
        assert!(serde_json::from_str::<ProtocolMessage>(
            r#"{"kind":"ready","protocol":2,"buildVersion":"1.0.19","port":4822,"token":"secret"}"#
        )
        .is_err());
    }

    #[test]
    fn admission_frame_is_exact_and_flush_failure_is_reported() {
        assert_eq!(DESKTOP_SERVER_PROTOCOL_VERSION, 2);
        let mut admitted = Vec::new();
        write_admission(&mut admitted).expect("admission write");
        assert_eq!(admitted, b"{\"kind\":\"admit\",\"protocol\":2}\n");

        struct FlushFailure(Vec<u8>);
        impl Write for FlushFailure {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0.extend_from_slice(bytes);
                Ok(bytes.len())
            }

            fn flush(&mut self) -> std::io::Result<()> {
                Err(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "fixture flush failure",
                ))
            }
        }

        let mut failure = FlushFailure(Vec::new());
        assert!(write_admission(&mut failure).is_err());
        assert_eq!(failure.0, DESKTOP_SERVER_ADMIT_FRAME);
    }

    #[test]
    fn port_probe_detects_an_occupied_port() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("listener");
        let port = listener.local_addr().unwrap().port();
        assert!(!port_is_available(port));
        drop(listener);
        assert!(port_is_available(port));
    }

    #[test]
    fn manager_starts_in_an_explicit_stopped_state_without_a_phantom_child() {
        let manager = DesktopSidecarManager::default();
        assert_eq!(manager.snapshot(), (ManagerPhase::Stopped, false));
    }

    fn launch_config(hosted_access: bool) -> DesktopRuntimeLaunchConfig {
        DesktopRuntimeLaunchConfig {
            port: 4822,
            hosted_access,
            // Disabled config may retain an exact hostname for the next enable.
            hostnames: vec!["device.tailnet.ts.net".into()],
            config_generation: 3,
            api_token: "a".repeat(64),
        }
    }

    #[test]
    fn hosted_environment_is_exact_and_never_changes_the_loopback_bind() {
        let off = launch_config(false);
        assert_eq!(serve_frontend(&off), "false");
        assert_eq!(
            allowed_api_hosts(&off),
            "127.0.0.1,localhost,tauri.localhost"
        );
        assert_eq!(
            allowed_api_origins(&off),
            "tauri://localhost,http://tauri.localhost,https://tauri.localhost"
        );

        let on = launch_config(true);
        assert_eq!(serve_frontend(&on), "true");
        assert_eq!(
            allowed_api_hosts(&on),
            "127.0.0.1,localhost,tauri.localhost,device.tailnet.ts.net"
        );
        assert_eq!(
            allowed_api_origins(&on),
            "tauri://localhost,http://tauri.localhost,https://tauri.localhost,https://device.tailnet.ts.net"
        );
        assert!(!allowed_api_hosts(&on).contains('*'));
        assert!(!allowed_api_origins(&on).contains('*'));
    }

    #[test]
    fn redacted_launch_config_debug_never_contains_the_token() {
        let config = launch_config(true);
        let debug = format!("{config:?}");
        assert!(debug.contains("[REDACTED]"));
        assert!(!debug.contains(&config.api_token));
    }
}

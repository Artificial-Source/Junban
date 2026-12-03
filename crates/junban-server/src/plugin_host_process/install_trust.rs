//! Desktop-only process launch policy. Once a desktop shell registers, no owner
//! in that process (including a restarted owner) can fall back to headless discovery.

use std::{
    fs,
    path::{Component, Path, PathBuf},
    sync::{LazyLock, OnceLock},
};

use tokio::sync::watch;

use super::{
    HOST_FILENAME, PluginHostProcessError, metadata_is_reparse_point, validate_executable_metadata,
};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(all(test, unix))]
mod tests;
#[cfg(windows)]
mod windows;

struct DesktopPolicy {
    binary: OnceLock<PathBuf>,
    blocked: LazyLock<watch::Sender<bool>>,
}

impl DesktopPolicy {
    const fn new() -> Self {
        Self {
            binary: OnceLock::new(),
            blocked: LazyLock::new(|| watch::Sender::new(false)),
        }
    }

    fn register(&self, binary: &Path) -> bool {
        let registered = self.binary.get_or_init(|| binary.to_owned());
        if registered != binary {
            self.reject();
            return false;
        }
        self.sibling(registered).is_ok()
    }

    fn reject(&self) {
        self.blocked.send_if_modified(|blocked| {
            let changed = !*blocked;
            *blocked = true;
            changed
        });
    }

    fn spawn_error(&self, error: std::io::Error) -> PluginHostProcessError {
        // Only before an OS child exists. A failed handshake, pipe setup or
        // guest load must still go through the existing teardown/fencing path.
        if self.binary.get().is_some() && installation_error(&error) {
            self.reject();
            PluginHostProcessError::InstallationUntrusted
        } else {
            PluginHostProcessError::SpawnFailed
        }
    }

    fn sibling(&self, binary: &Path) -> Result<PathBuf, PluginHostProcessError> {
        if !*self.blocked.borrow() {
            if let Some(path) = checked_sibling(binary) {
                return Ok(path);
            }
            self.reject();
        }
        Err(PluginHostProcessError::InstallationUntrusted)
    }
}

static DESKTOP: DesktopPolicy = DesktopPolicy::new();

/// Register the absolute executable captured at desktop startup, before starting
/// any owner. Rejecting a missing, changed or unsafe path disables only plugins,
/// and is sticky until process exit. Headless servers do not call this function.
pub fn desktop_installation_trusted(binary: &Path) -> bool {
    DESKTOP.register(binary)
}

/// Initial value and subsequent trust-loss notification for native status/UI.
/// Subscribing neither registers desktop policy nor enables a disabled host.
pub fn desktop_installation_blocked() -> watch::Receiver<bool> {
    DESKTOP.blocked.subscribe()
}

pub(super) fn desktop_sibling() -> Option<Result<PathBuf, PluginHostProcessError>> {
    DESKTOP.binary.get().map(|binary| DESKTOP.sibling(binary))
}

pub(super) fn spawn_error(error: std::io::Error) -> PluginHostProcessError {
    DESKTOP.spawn_error(error)
}

fn installation_error(error: &std::io::Error) -> bool {
    use std::io::ErrorKind::{IsADirectory, NotADirectory, NotFound, PermissionDenied};

    if matches!(
        error.kind(),
        PermissionDenied | NotFound | NotADirectory | IsADirectory
    ) {
        return true;
    }
    let Some(code) = error.raw_os_error() else {
        return false;
    };
    #[cfg(windows)]
    return windows::loader_error(code);
    #[cfg(unix)]
    {
        #[cfg(target_os = "macos")]
        if matches!(
            code,
            libc::EBADEXEC | libc::EBADARCH | libc::ESHLIBVERS | libc::EBADMACHO
        ) {
            return true;
        }
        #[cfg(target_os = "linux")]
        if matches!(code, libc::ELIBACC | libc::ELIBBAD | libc::ELIBEXEC) {
            return true;
        }
        matches!(code, libc::ENOEXEC | libc::ELOOP | libc::ENAMETOOLONG)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Entry {
    Ancestor,
    Directory,
    Binary,
}

// Check root first: after checking a directory we know a weaker principal
// cannot substitute the next entry between its check and Command::spawn. No
// claim is made against the install owner or an administrator replacing Junban.
fn checked_sibling(binary: &Path) -> Option<PathBuf> {
    if !binary.is_absolute() || binary.file_name().is_none() {
        return None;
    }
    let principal = Principal::current()?;
    let mut path = PathBuf::with_capacity(binary.as_os_str().len());
    let mut components = binary.parent()?.components().peekable();
    while let Some(component) = components.next() {
        match component {
            Component::CurDir | Component::ParentDir => return None,
            Component::Prefix(prefix) => {
                path.push(prefix.as_os_str());
                continue;
            }
            Component::RootDir | Component::Normal(_) => path.push(component),
        }
        let metadata = fs::symlink_metadata(&path).ok()?;
        let entry = if components.peek().is_some() {
            Entry::Ancestor
        } else {
            Entry::Directory
        };
        if !metadata.is_dir()
            || metadata_is_reparse_point(&metadata)
            || !principal.trusted(&path, &metadata, entry)
        {
            return None;
        }
    }
    let metadata = validate_executable_metadata(binary).ok()?;
    if !principal.trusted(binary, &metadata, Entry::Binary) {
        return None;
    }
    path.push(HOST_FILENAME);
    let metadata = validate_executable_metadata(&path).ok()?;
    principal
        .trusted(&path, &metadata, Entry::Binary)
        .then_some(path)
}

#[cfg(windows)]
use windows::Principal;

#[cfg(unix)]
struct Principal(libc::uid_t);

#[cfg(unix)]
impl Principal {
    #[allow(unsafe_code)]
    fn current() -> Option<Self> {
        // SAFETY: geteuid takes no arguments and always returns the effective UID.
        Some(Self(unsafe { libc::geteuid() }))
    }

    fn trusted(&self, path: &Path, metadata: &fs::Metadata, entry: Entry) -> bool {
        use std::os::unix::fs::MetadataExt;

        self.trusted_mode(metadata.uid(), metadata.gid(), metadata.mode())
            && self.acl_trusted(path)
            && (entry != Entry::Binary || effective_execute(path))
    }

    fn trusted_mode(&self, owner: libc::uid_t, group: libc::gid_t, mode: u32) -> bool {
        // On Linux the group-class mode bits include the POSIX access ACL mask:
        // no named user/group can obtain effective write outside that mask.
        // On macOS gid 80 is the OS administrators group, not a name lookup.
        (owner == 0 || owner == self.0)
            && mode & 0o002 == 0
            && (mode & 0o020 == 0 || (cfg!(target_os = "macos") && group == 80))
    }

    fn acl_trusted(&self, _path: &Path) -> bool {
        #[cfg(target_os = "macos")]
        return macos::acl_trusted(_path, self.0);
        #[cfg(not(target_os = "macos"))]
        cfg!(target_os = "linux")
    }
}

#[cfg(unix)]
fn effective_execute(path: &Path) -> bool {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};

    let Ok(name) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: NUL-terminated name lives through this read-only kernel access
    // check. AT_EACCESS uses the same effective identity as the eventual exec.
    #[allow(unsafe_code)]
    unsafe {
        libc::faccessat(libc::AT_FDCWD, name.as_ptr(), libc::X_OK, libc::AT_EACCESS) == 0
    }
}

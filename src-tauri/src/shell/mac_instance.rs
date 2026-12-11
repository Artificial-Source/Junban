//! A per-user rendezvous in Darwin's private cache, independent of TMPDIR and the bundle name.
use super::{AppHandle, Desktop, Launch, Manager, RESTART_ONLY, activate};
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions, TryLockError},
    io::{self, Read, Write},
    os::{
        fd::AsRawFd,
        unix::{
            ffi::OsStrExt,
            fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt},
            net::{UnixListener, UnixStream},
        },
    },
    path::{Path, PathBuf},
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn uid() -> libc::uid_t {
    // SAFETY: geteuid takes no arguments and reads the effective UID.
    #[allow(unsafe_code)]
    unsafe {
        libc::geteuid()
    }
}
fn cache() -> io::Result<PathBuf> {
    let mut path = [0u8; libc::PATH_MAX as usize];
    // SAFETY: path is writable for its declared length; confstr includes the trailing NUL.
    #[allow(unsafe_code)]
    let n = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_CACHE_DIR,
            path.as_mut_ptr().cast(),
            path.len(),
        )
    };
    if !(2..=path.len()).contains(&n) {
        return Err(io::Error::other("No private per-user cache directory"));
    }
    Ok(PathBuf::from(OsStr::from_bytes(&path[..n - 1])))
}
fn private_dir(dir: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() || meta.uid() != uid() || meta.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Singleton directory is not private to this user",
        ));
    }
    Ok(())
}
fn same_user_peer(socket: &UnixStream) -> io::Result<()> {
    let (mut user, mut group) = (0, 0);
    // SAFETY: socket is live, and both uid/gid out-pointers are valid.
    #[allow(unsafe_code)]
    if unsafe { libc::getpeereid(socket.as_raw_fd(), &mut user, &mut group) } != 0 {
        return Err(io::Error::last_os_error());
    }
    if user != uid() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Not this user's Junban instance",
        ));
    }
    Ok(())
}
struct Guard {
    path: PathBuf,
    _lock: File,
}
impl Drop for Guard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}
impl tauri::Resource for Guard {}
pub(super) struct Primary {
    guard: Guard,
    listener: UnixListener,
}
impl Primary {
    pub fn enter(launch: Launch) -> io::Result<Option<Self>> {
        Self::claim(&cache()?, launch)
    }
    fn claim(cache: &Path, launch: Launch) -> io::Result<Option<Self>> {
        private_dir(cache)?;
        let dir = cache.join("junban-si");
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            result => result?,
        }
        private_dir(&dir)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(dir.join("lock"))?;
        let path = dir.join("s");
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            match lock.try_lock() {
                Ok(()) => {
                    match fs::symlink_metadata(&path) {
                        Ok(m) if m.file_type().is_socket() && m.uid() == uid() => {
                            fs::remove_file(&path)?
                        }
                        Ok(_) => return Err(io::Error::other("Unexpected singleton socket entry")),
                        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                        Err(e) => return Err(e),
                    }
                    let listener = UnixListener::bind(&path)?;
                    let guard = Guard { path, _lock: lock };
                    listener.set_nonblocking(true)?;
                    return Ok(Some(Self { guard, listener }));
                }
                Err(TryLockError::Error(e)) => return Err(e),
                Err(TryLockError::WouldBlock) => (),
            }
            match UnixStream::connect(&path) {
                Ok(mut stream) => {
                    same_user_peer(&stream)?;
                    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
                    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
                    let request = match launch {
                        Launch::Main => b'm',
                        Launch::Capture => b'c',
                        Launch::Hidden => b'h',
                    };
                    let mut ack = [0];
                    if stream.write_all(&[request]).is_ok()
                        && stream.read_exact(&mut ack).is_ok()
                        && ack == [1]
                    {
                        return Ok(None);
                    }
                }
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::ConnectionRefused | io::ErrorKind::NotFound
                    ) =>
                {
                    ()
                }
                Err(e) => return Err(e),
            }
            if Instant::now() >= deadline {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Junban's current user instance did not respond",
                ));
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }
    pub fn listen(self, app: &AppHandle) -> io::Result<()> {
        let listener = tauri::async_runtime::block_on(async {
            tokio::net::UnixListener::from_std(self.listener)
        })?;
        // Tauri clears resources on exit. Drop removes the socket while the
        // election lock is held. A crash releases the kernel lock without unlinking it.
        app.resources_table().add(self.guard);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let (mut peer, _) =
                    super::accept::with_backoff(async || listener.accept().await).await;
                if !peer.peer_cred().is_ok_and(|cred| cred.uid() == uid()) {
                    continue;
                }
                let Ok(Ok(intent)) =
                    tokio::time::timeout(Duration::from_secs(1), peer.read_u8()).await
                else {
                    continue;
                };
                let launch = match intent {
                    b'h' => Launch::Hidden,
                    b'm' => Launch::Main,
                    b'c' => Launch::Capture,
                    _ => continue,
                };
                let desktop = app.state::<Desktop>();
                let accept =
                    desktop.running() || desktop.phase.load(Ordering::Acquire) == RESTART_ONLY;
                if accept && launch != Launch::Hidden {
                    activate(&app, launch);
                }
                let _ = peer.write_u8(u8::from(accept)).await;
            }
        });
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinct_private_cache_roots_elect_independent_primaries_and_recover_stale_socket() {
        let caches: Vec<_> = (0..2)
            .map(|_| {
                tempfile::Builder::new()
                    .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
                    .tempdir()
                    .unwrap()
            })
            .collect();
        let a = Primary::claim(caches[0].path(), Launch::Main)
            .unwrap()
            .unwrap();
        let _b = Primary::claim(caches[1].path(), Launch::Hidden)
            .unwrap()
            .unwrap();
        let listener = a.listener.try_clone().unwrap();
        listener.set_nonblocking(false).unwrap();
        let handler = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            same_user_peer(&socket).unwrap();
            let mut intent = [0];
            socket.read_exact(&mut intent).unwrap();
            assert_eq!(intent, [b'c']);
            socket.write_all(&[1]).unwrap();
        });
        assert!(
            Primary::claim(caches[0].path(), Launch::Capture)
                .unwrap()
                .is_none()
        );
        handler.join().unwrap();
        let socket = a.guard.path.clone();
        drop(a);
        assert!(!socket.exists());
        drop(UnixListener::bind(&socket).unwrap());
        assert!(
            Primary::claim(caches[0].path(), Launch::Main)
                .unwrap()
                .is_some()
        );
    }
    #[test]
    fn rejects_public_or_symlinked_rendezvous_directory() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let root = tempfile::tempdir().unwrap();
        fs::set_permissions(root.path(), fs::Permissions::from_mode(0o755)).unwrap();
        assert!(Primary::claim(root.path(), Launch::Main).is_err());
        fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
        symlink(root.path(), root.path().join("junban-si")).unwrap();
        assert!(Primary::claim(root.path(), Launch::Main).is_err());
    }
}

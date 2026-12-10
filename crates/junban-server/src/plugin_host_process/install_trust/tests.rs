//! Check installation trust against real filesystem permissions. A protected
//! binary name alone is not enough if a parent directory is replaceable.

use std::os::unix::fs::{DirBuilderExt, PermissionsExt, symlink};

use super::*;
use crate::test_executable::write_executable;

struct Installation {
    root: PathBuf,
    dir: PathBuf,
    app: PathBuf,
    host: PathBuf,
}

impl Installation {
    fn new() -> Self {
        // /tmp is deliberately not a trusted ancestor. Place only our private,
        // uniquely named fixture beneath the test user's normally protected home.
        let root = std::env::home_dir()
            .unwrap()
            .join(format!(".junban-trust-test-{}", uuid::Uuid::now_v7()));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let dir = root.join("bin");
        fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let app = dir.join("junban-desktop");
        let host = dir.join(HOST_FILENAME);
        for file in [&app, &host] {
            write_executable(file, b"trust fixture; never executed");
        }
        Self {
            root,
            dir,
            app,
            host,
        }
    }
}

impl Drop for Installation {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn mode(path: &Path, bits: u32) {
    fs::set_permissions(path, fs::Permissions::from_mode(bits)).unwrap();
}

#[test]
fn both_executables_and_replaceable_ancestors_must_be_protected() {
    let install = Installation::new();
    assert_eq!(
        checked_sibling(&install.app).as_ref(),
        Some(&install.host),
        "secure fixture requires protected home ancestors"
    );
    for path in [&install.root, &install.dir, &install.app, &install.host] {
        mode(path, 0o702);
        assert_eq!(
            checked_sibling(&install.app),
            None,
            "accepted other-write: {path:?}"
        );
        mode(path, 0o700);
        #[cfg(target_os = "linux")]
        {
            mode(path, 0o720);
            assert_eq!(
                checked_sibling(&install.app),
                None,
                "accepted group-write: {path:?}"
            );
            mode(path, 0o700);
        }
    }
    for file in [&install.app, &install.host] {
        mode(file, 0o600);
        assert_eq!(checked_sibling(&install.app), None);
        if Principal::current().unwrap().0 != 0 {
            mode(file, 0o601); // another principal has x, but the owner does not
            assert_eq!(checked_sibling(&install.app), None);
        }
        mode(file, 0o700);
    }
    assert!(checked_sibling(&install.app).is_some());
}

#[test]
fn no_link_or_parent_indirection_or_alternate_host() {
    let install = Installation::new();
    let alias_dir = install.root.join("alias");
    symlink(&install.dir, &alias_dir).unwrap();
    assert_eq!(checked_sibling(&alias_dir.join("junban-desktop")), None);
    let alias_app = install.dir.join("alias-app");
    symlink(&install.app, &alias_app).unwrap();
    assert_eq!(checked_sibling(&alias_app), None);
    assert_eq!(
        checked_sibling(&install.dir.join("../bin/junban-desktop")),
        None
    );
    assert_eq!(checked_sibling(Path::new("bin/junban-desktop")), None);
    fs::remove_file(&install.host).unwrap();
    assert_eq!(checked_sibling(&install.app), None);
    symlink(&install.app, &install.host).unwrap();
    assert_eq!(checked_sibling(&install.app), None);
    fs::remove_file(&install.host).unwrap();
    fs::create_dir(&install.host).unwrap();
    assert_eq!(checked_sibling(&install.app), None);
}

#[test]
fn boot_and_later_launch_rejection_are_sticky_for_existing_and_late_subscribers() {
    let install = Installation::new();
    let policy = DesktopPolicy::new();
    let mut warning = policy.blocked.subscribe();
    assert!(policy.register(&install.app));
    assert!(!*warning.borrow_and_update());
    mode(&install.dir, 0o703);
    assert_eq!(
        policy.sibling(policy.binary.get().unwrap()),
        Err(PluginHostProcessError::InstallationUntrusted)
    );
    assert!(warning.has_changed().unwrap());
    assert!(*warning.borrow_and_update());
    mode(&install.dir, 0o700);
    assert!(!policy.register(&install.app));
    assert!(*policy.blocked.subscribe().borrow());
    assert!(!warning.has_changed().unwrap());
    let policy = DesktopPolicy::new();
    assert!(!policy.register(Path::new("")));
    assert!(!policy.register(&install.app));
    assert!(*policy.blocked.subscribe().borrow());
}

#[cfg(target_os = "linux")]
#[test]
fn effective_posix_acl_write_is_rejected_but_a_masked_grant_is_not() {
    let install = Installation::new();
    let uid = if Principal::current().unwrap().0 == 13371 {
        13372
    } else {
        13371
    };
    let acl = |spec: &str| {
        assert!(
            std::process::Command::new("/usr/bin/setfacl")
                .args(["-m", spec])
                .arg(&install.host)
                .status()
                .expect("install the Linux acl package")
                .success()
        );
    };
    acl(&format!("u:{uid}:rw,m::r"));
    assert!(checked_sibling(&install.app).is_some());
    acl("m::rw");
    assert_eq!(checked_sibling(&install.app), None);
}

#[test]
fn only_root_current_uid_and_macos_admin_group_may_write() {
    let user = Principal(501);
    assert!(user.trusted_mode(0, 42, 0o755));
    assert!(user.trusted_mode(501, 42, 0o700));
    assert!(!user.trusted_mode(502, 80, 0o555));
    assert!(!user.trusted_mode(0, 42, 0o775));
    assert!(!user.trusted_mode(0, 80, 0o777));
    assert_eq!(user.trusted_mode(0, 80, 0o775), cfg!(target_os = "macos"));
}

#[test]
fn os_loader_or_access_rejection_is_sticky_only_for_desktop_before_spawn() {
    let install = Installation::new();
    for errno in [libc::EACCES, libc::ENOENT, libc::ENOEXEC] {
        let policy = DesktopPolicy::new();
        assert_eq!(
            policy.spawn_error(std::io::Error::from_raw_os_error(errno)),
            PluginHostProcessError::SpawnFailed
        );
        assert!(policy.register(&install.app));
        assert_eq!(
            policy.spawn_error(std::io::Error::from_raw_os_error(libc::EAGAIN)),
            PluginHostProcessError::SpawnFailed
        );
        assert!(!*policy.blocked.borrow());
        assert_eq!(
            policy.spawn_error(std::io::Error::from_raw_os_error(errno)),
            PluginHostProcessError::InstallationUntrusted
        );
        assert!(*policy.blocked.borrow());
    }
    // Mode/ACL inspection cannot detect a missing interpreter. Ask the real
    // loader to resolve a path beneath a non-directory; no program can start.
    write_executable(&install.host, b"#!/dev/null/junban-missing-loader\n");
    let policy = DesktopPolicy::new();
    assert!(policy.register(&install.app));
    let error = std::process::Command::new(&install.host)
        .status()
        .unwrap_err();
    assert_eq!(
        policy.spawn_error(error),
        PluginHostProcessError::InstallationUntrusted
    );
    assert!(*policy.blocked.borrow());
}

//! Write executable test fixtures that can be started straight away.
//!
//! Linux refuses to run a file while any process holds it open for writing
//! (`ETXTBSY`). A process that another test thread is starting holds a copy of
//! every descriptor this test process has open until its own `exec`, so a
//! fixture written here and started at once fails at random while tests run in
//! parallel. Writing the file from a short-lived child means this process never
//! opens it for writing, and the child's descriptors are closed once it exits.

use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Stdio},
};

/// Create or replace `path` with `contents`, executable by its owner only.
pub(crate) fn write_executable(path: &Path, contents: &[u8]) {
    let mut writer = Command::new("/bin/sh")
        .args(["-c", r#"cat > "$1""#, "sh"])
        .arg(path)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    writer.stdin.take().unwrap().write_all(contents).unwrap();
    assert!(writer.wait().unwrap().success(), "{}", path.display());
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

#[test]
fn written_executables_start_while_other_threads_start_processes() {
    let root = crate::temp_dir::unique_temp("executable-fixture");
    std::thread::scope(|scope| {
        for thread in 0..4 {
            let root = &root;
            scope.spawn(move || {
                for index in 0..100 {
                    let path = root.join(format!("fixture-{thread}-{index}"));
                    write_executable(&path, b"#!/bin/sh\nexit 0\n");
                    let status = Command::new(&path).status();
                    assert!(
                        matches!(&status, Ok(status) if status.success()),
                        "{}: {status:?}",
                        path.display()
                    );
                }
            });
        }
    });
    fs::remove_dir_all(root).unwrap();
}

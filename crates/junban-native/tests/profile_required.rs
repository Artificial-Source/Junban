//! The unshipped pilot must never open the user's real profile by default.
use std::process::Command;

#[test]
fn launching_without_a_profile_is_refused_before_touching_any_data() {
    let home = std::env::temp_dir().join(format!("junban-native-home-{}", std::process::id()));
    std::fs::create_dir_all(&home).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_junban-native"))
        .env("HOME", &home)
        .env("XDG_DATA_HOME", home.join("data"))
        .env("APPDATA", &home)
        .env_remove("DISPLAY")
        .env_remove("WAYLAND_DISPLAY")
        .output()
        .unwrap();
    let created = std::fs::read_dir(&home).unwrap().count();
    std::fs::remove_dir_all(&home).unwrap();
    assert_eq!(output.status.code(), Some(2), "clap usage error expected");
    assert!(String::from_utf8_lossy(&output.stderr).contains("--data-dir"));
    assert_eq!(created, 0, "no default profile may be created");
}

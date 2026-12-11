//! Declare the native desktop command vocabulary to Tauri at build time; which
//! documents may invoke it is a separate runtime decision.

fn main() {
    println!("cargo::rustc-check-cfg=cfg(junban_startup_faults)");
    let manifest = tauri_build::AppManifest::new().commands(&[
        "retry_start",
        "quit_startup",
        "desktop_bootstrap",
        "desktop_status",
        "desktop_window_action",
        "desktop_quit",
        "desktop_set_autostart",
        "desktop_set_shortcut",
        "desktop_copy_token",
        "desktop_rotate_token",
        "desktop_open_capture",
        "desktop_hide_capture",
        "desktop_recovered_capture_draft",
        "desktop_clear_recovered_capture_draft",
        "desktop_voice_session",
        "desktop_admit_microphone",
        "desktop_trusted_gesture",
        "desktop_prepare_download",
        "desktop_bind_download",
        "desktop_finish_download",
        "desktop_restart",
        "desktop_check_update",
        "desktop_install_update",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("desktop build configuration");
}

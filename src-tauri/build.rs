fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "retry_start",
        "quit_startup",
        "desktop_bootstrap",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("desktop build configuration");
}

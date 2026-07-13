const APP_COMMANDS: &[&str] = &[
    "complete_shutdown",
    "cancel_shutdown",
    "renderer_ready_for_shutdown",
    "native_notification_status",
    "native_request_notification_permission",
    "deliver_native_reminder",
    "durable_ensure_database_directory",
    "durable_write_database_temp",
    "durable_write_save_marker_temp",
    "durable_write_migration_backup_temp",
    "durable_rename_database_artifact",
    "durable_remove_database_artifact",
];

fn main() {
    let attributes = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS));
    tauri_build::try_build(attributes).expect("failed to build Tauri command permissions");
}

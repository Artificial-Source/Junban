use crate::desktop_runtime_config::{
    load_or_create_config, replace_config_port, DesktopRuntimeLaunchConfig, DesktopRuntimePaths,
};
use crate::desktop_sidecar::{
    launch_spec, recover_pre_cutover_backup, verify_desktop_artifact, DesktopRuntimeError,
    DesktopSidecarManager, DESKTOP_SERVER_PROTOCOL_VERSION,
};
use std::sync::Arc;
use tauri::{AppHandle, Manager, WebviewWindow};

const MAIN_WINDOW_LABEL: &str = "main";
const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture";

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopRuntimeConfigResponse {
    protocol: u8,
    build_version: String,
    port: u16,
    api_base: String,
    api_token: String,
    log_location: String,
}

pub(crate) struct DesktopRuntimeState {
    manager: Arc<DesktopSidecarManager>,
}

impl Default for DesktopRuntimeState {
    fn default() -> Self {
        Self {
            manager: Arc::new(DesktopSidecarManager::default()),
        }
    }
}

fn require_main_window(window: &WebviewWindow) -> Result<(), DesktopRuntimeError> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RUNTIME_FORBIDDEN",
            "Only the main application renderer may mutate desktop runtime state",
        ));
    }
    Ok(())
}

fn runtime_config_window_allowed(label: &str) -> bool {
    label == MAIN_WINDOW_LABEL || label == QUICK_CAPTURE_WINDOW_LABEL
}

fn require_runtime_config_window(window: &WebviewWindow) -> Result<(), DesktopRuntimeError> {
    if !runtime_config_window_allowed(window.label()) {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RUNTIME_FORBIDDEN",
            "Only a trusted application renderer may access desktop server credentials",
        ));
    }
    Ok(())
}

fn paths_for_app(app: &AppHandle) -> Result<DesktopRuntimePaths, DesktopRuntimeError> {
    let app_data = app.path().app_data_dir().map_err(|_| {
        DesktopRuntimeError::new(
            "DESKTOP_APP_DATA_UNAVAILABLE",
            "The desktop application data directory is unavailable",
        )
    })?;
    Ok(DesktopRuntimePaths::new(&app_data))
}

fn response(config: &DesktopRuntimeLaunchConfig) -> DesktopRuntimeConfigResponse {
    DesktopRuntimeConfigResponse {
        protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
        build_version: env!("CARGO_PKG_VERSION").into(),
        port: config.port,
        api_base: format!("http://127.0.0.1:{}/api", config.port),
        api_token: config.api_token.clone(),
        log_location: "AppData/desktop-runtime/logs/sidecar.log".into(),
    }
}

impl DesktopRuntimeState {
    fn start_with_config(
        &self,
        app: &AppHandle,
        paths: DesktopRuntimePaths,
        config: DesktopRuntimeLaunchConfig,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        // Tauri development renderers never invoke this command because their
        // VITE_TAURI_DEV gate stays on the isolated source Hono profile. A
        // packaged debug bundle is still a real artifact and must use the
        // verified server authority rather than sql.js fallback.
        let artifact = verify_desktop_artifact(app)?;
        let spec = launch_spec(app, artifact, config.clone(), paths)?;
        self.manager.ensure_started(spec)?;
        Ok(response(&config))
    }

    pub(crate) fn runtime_config(
        &self,
        app: &AppHandle,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        let paths = paths_for_app(app)?;
        let config = load_or_create_config(&paths).map_err(DesktopRuntimeError::from)?;
        self.start_with_config(app, paths, config)
    }

    pub(crate) fn retry(
        &self,
        app: &AppHandle,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        self.runtime_config(app)
    }

    pub(crate) fn set_port(
        &self,
        app: &AppHandle,
        port: u16,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        self.manager.stop()?;
        let paths = paths_for_app(app)?;
        let config = replace_config_port(&paths, port).map_err(DesktopRuntimeError::from)?;
        self.start_with_config(app, paths, config)
    }

    pub(crate) fn stop(&self) -> Result<(), DesktopRuntimeError> {
        self.manager.stop()
    }

    pub(crate) fn restore_pre_cutover_backup(
        &self,
        app: &AppHandle,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        self.manager.stop()?;
        let paths = paths_for_app(app)?;
        let config = load_or_create_config(&paths).map_err(DesktopRuntimeError::from)?;
        let artifact = verify_desktop_artifact(app)?;
        let spec = launch_spec(app, artifact, config.clone(), paths)?;
        recover_pre_cutover_backup(&spec)?;
        self.manager.ensure_started(spec)?;
        Ok(response(&config))
    }
}

#[tauri::command]
pub(crate) fn desktop_runtime_config(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_runtime_config_window(&window)?;
    state.runtime_config(&app)
}

#[tauri::command]
pub(crate) fn desktop_runtime_retry(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_main_window(&window)?;
    state.retry(&app)
}

#[tauri::command]
pub(crate) fn desktop_runtime_set_port(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
    port: u16,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_main_window(&window)?;
    state.set_port(&app, port)
}

#[tauri::command]
pub(crate) fn desktop_restore_pre_cutover_backup(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
    accept_post_cutover_data_loss: bool,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_main_window(&window)?;
    if !accept_post_cutover_data_loss {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RECOVERY_CONFIRMATION_REQUIRED",
            "Explicit recovery requires accepting loss of all post-cutover changes",
        ));
    }
    state.restore_pre_cutover_backup(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_trusted_renderer_labels_may_read_runtime_config() {
        assert!(runtime_config_window_allowed(MAIN_WINDOW_LABEL));
        assert!(runtime_config_window_allowed(QUICK_CAPTURE_WINDOW_LABEL));
        assert!(!runtime_config_window_allowed("untrusted-window"));
        assert!(!runtime_config_window_allowed("quick-capture-preview"));
    }

    #[test]
    fn public_runtime_config_uses_loopback_and_never_places_token_in_url() {
        let config = DesktopRuntimeLaunchConfig {
            port: 4822,
            api_token: "a".repeat(64),
        };
        let response = response(&config);
        assert_eq!(response.api_base, "http://127.0.0.1:4822/api");
        assert!(!response.api_base.contains(&response.api_token));
        assert_eq!(response.api_token.len(), 64);
    }
}

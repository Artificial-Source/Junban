use crate::desktop_runtime_config::{
    load_or_create_config, normalize_hostnames, replace_config_port, replace_hosted_access,
    rotate_api_token, DesktopRuntimeLaunchConfig, DesktopRuntimePaths,
};
use crate::desktop_sidecar::{
    launch_spec, recover_pre_cutover_backup, verify_desktop_artifact, DesktopRuntimeError,
    DesktopSidecarManager, DESKTOP_SERVER_PROTOCOL_VERSION,
};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, WebviewWindow};

const MAIN_WINDOW_LABEL: &str = "main";
const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture";
const DATABASE_LOCATION: &str = "AppData/ASF Junban/server/junban.db";

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopRuntimeConnectionResponse {
    protocol: u8,
    build_version: String,
    port: u16,
    api_base: String,
    api_token: String,
    log_location: String,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopRuntimeConfigResponse {
    protocol: u8,
    build_version: String,
    port: u16,
    api_base: String,
    api_token: String,
    log_location: String,
    hosted_access: bool,
    hostnames: Vec<String>,
    config_generation: u32,
    database_location: String,
    tailscale_serve_command: String,
    served_urls: Vec<String>,
}

pub(crate) struct DesktopRuntimeState {
    manager: Arc<DesktopSidecarManager>,
    operation: Mutex<()>,
}

impl Default for DesktopRuntimeState {
    fn default() -> Self {
        Self {
            manager: Arc::new(DesktopSidecarManager::default()),
            operation: Mutex::new(()),
        }
    }
}

fn require_main_window(window: &WebviewWindow) -> Result<(), DesktopRuntimeError> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RUNTIME_FORBIDDEN",
            "Only the main application renderer may access desktop runtime authority",
        ));
    }
    Ok(())
}

fn require_quick_capture_window(window: &WebviewWindow) -> Result<(), DesktopRuntimeError> {
    if window.label() != QUICK_CAPTURE_WINDOW_LABEL {
        return Err(DesktopRuntimeError::new(
            "DESKTOP_RUNTIME_FORBIDDEN",
            "Only Quick Capture may access the limited desktop server connection",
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

fn connection_response(config: &DesktopRuntimeLaunchConfig) -> DesktopRuntimeConnectionResponse {
    DesktopRuntimeConnectionResponse {
        protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
        build_version: env!("CARGO_PKG_VERSION").into(),
        port: config.port,
        api_base: format!("http://127.0.0.1:{}/api", config.port),
        api_token: config.api_token.clone(),
        log_location: "AppData/desktop-runtime/logs/sidecar.log".into(),
    }
}

fn response(config: &DesktopRuntimeLaunchConfig) -> DesktopRuntimeConfigResponse {
    let connection = connection_response(config);
    DesktopRuntimeConfigResponse {
        protocol: connection.protocol,
        build_version: connection.build_version,
        port: connection.port,
        api_base: connection.api_base,
        api_token: connection.api_token,
        log_location: connection.log_location,
        hosted_access: config.hosted_access,
        hostnames: config.hostnames.clone(),
        config_generation: config.config_generation,
        database_location: DATABASE_LOCATION.into(),
        tailscale_serve_command: format!("tailscale serve --bg http://127.0.0.1:{}", config.port),
        served_urls: config
            .hostnames
            .iter()
            .map(|hostname| format!("https://{hostname}"))
            .collect(),
    }
}

impl DesktopRuntimeState {
    fn lock_operation(&self) -> Result<std::sync::MutexGuard<'_, ()>, DesktopRuntimeError> {
        self.operation.lock().map_err(|_| {
            DesktopRuntimeError::new(
                "DESKTOP_RUNTIME_STATE_UNAVAILABLE",
                "The desktop server operation state is unavailable",
            )
        })
    }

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
        let _operation = self.lock_operation()?;
        let paths = paths_for_app(app)?;
        let config = load_or_create_config(&paths).map_err(DesktopRuntimeError::from)?;
        self.start_with_config(app, paths, config)
    }

    pub(crate) fn runtime_connection_config(
        &self,
        app: &AppHandle,
    ) -> Result<DesktopRuntimeConnectionResponse, DesktopRuntimeError> {
        let _operation = self.lock_operation()?;
        let paths = paths_for_app(app)?;
        let config = load_or_create_config(&paths).map_err(DesktopRuntimeError::from)?;
        let full = self.start_with_config(app, paths, config)?;
        Ok(DesktopRuntimeConnectionResponse {
            protocol: full.protocol,
            build_version: full.build_version,
            port: full.port,
            api_base: full.api_base,
            api_token: full.api_token,
            log_location: full.log_location,
        })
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
        if port == 0 {
            return Err(DesktopRuntimeError::from(
                "DESKTOP_RUNTIME_PORT_INVALID".to_string(),
            ));
        }
        let _operation = self.lock_operation()?;
        self.manager.stop()?;
        let paths = paths_for_app(app)?;
        let config = replace_config_port(&paths, port).map_err(DesktopRuntimeError::from)?;
        self.start_with_config(app, paths, config)
    }

    pub(crate) fn set_hosted_access(
        &self,
        app: &AppHandle,
        hosted_access: bool,
        hostnames: Vec<String>,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        let hostnames = normalize_hostnames(hostnames).map_err(DesktopRuntimeError::from)?;
        if hosted_access && hostnames.is_empty() {
            return Err(DesktopRuntimeError::from(
                "DESKTOP_RUNTIME_HOSTNAME_REQUIRED".to_string(),
            ));
        }
        let _operation = self.lock_operation()?;
        self.manager.stop()?;
        let paths = paths_for_app(app)?;
        let config = replace_hosted_access(&paths, hosted_access, hostnames)
            .map_err(DesktopRuntimeError::from)?;
        self.start_with_config(app, paths, config)
    }

    pub(crate) fn rotate_token(
        &self,
        app: &AppHandle,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        let _operation = self.lock_operation()?;
        self.manager.stop()?;
        let paths = paths_for_app(app)?;
        let config = rotate_api_token(&paths).map_err(DesktopRuntimeError::from)?;
        self.start_with_config(app, paths, config)
    }

    pub(crate) fn stop(&self) -> Result<(), DesktopRuntimeError> {
        let _operation = self.lock_operation()?;
        self.manager.stop()
    }

    pub(crate) fn restore_pre_cutover_backup(
        &self,
        app: &AppHandle,
    ) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
        let _operation = self.lock_operation()?;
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
    require_main_window(&window)?;
    state.runtime_config(&app)
}

#[tauri::command]
pub(crate) fn desktop_runtime_connection_config(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
) -> Result<DesktopRuntimeConnectionResponse, DesktopRuntimeError> {
    require_quick_capture_window(&window)?;
    state.runtime_connection_config(&app)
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
pub(crate) fn desktop_runtime_set_hosted_access(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
    hosted_access: bool,
    hostnames: Vec<String>,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_main_window(&window)?;
    state.set_hosted_access(&app, hosted_access, hostnames)
}

#[tauri::command]
pub(crate) fn desktop_runtime_rotate_token(
    window: WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, DesktopRuntimeState>,
) -> Result<DesktopRuntimeConfigResponse, DesktopRuntimeError> {
    require_main_window(&window)?;
    state.rotate_token(&app)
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

    fn launch_config() -> DesktopRuntimeLaunchConfig {
        DesktopRuntimeLaunchConfig {
            port: 4822,
            hosted_access: true,
            hostnames: vec!["device.tailnet.ts.net".into()],
            config_generation: 4,
            api_token: "a".repeat(64),
        }
    }

    #[test]
    fn public_runtime_config_uses_exact_safe_guidance_without_token_in_urls() {
        let config = launch_config();
        let response = response(&config);
        assert_eq!(response.api_base, "http://127.0.0.1:4822/api");
        assert!(!response.api_base.contains(&response.api_token));
        assert_eq!(response.api_token.len(), 64);
        assert_eq!(response.database_location, DATABASE_LOCATION);
        assert_eq!(
            response.tailscale_serve_command,
            "tailscale serve --bg http://127.0.0.1:4822"
        );
        assert_eq!(response.served_urls, ["https://device.tailnet.ts.net"]);
        assert_eq!(response.config_generation, 4);
    }

    #[test]
    fn quick_capture_response_contains_only_the_connection_it_needs() {
        let value = serde_json::to_value(connection_response(&launch_config())).unwrap();
        assert_eq!(
            value
                .as_object()
                .unwrap()
                .keys()
                .cloned()
                .collect::<std::collections::BTreeSet<_>>(),
            [
                "apiBase",
                "apiToken",
                "buildVersion",
                "logLocation",
                "port",
                "protocol",
            ]
            .into_iter()
            .map(str::to_string)
            .collect()
        );
        assert!(value.get("hostnames").is_none());
        assert!(value.get("tailscaleServeCommand").is_none());
    }
}

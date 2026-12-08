//! Coordinate the global Quick Capture binding with the saved setting; an
//! unavailable native shortcut must not be reported as registered.

use junban_server::HostedOwner;
use serde::Serialize;
use tauri::{AppHandle, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[derive(Default)]
pub(super) struct ShortcutStateOs {
    active: Option<Shortcut>,
    unavailable: Option<String>,
    error: Option<String>,
}
#[derive(Serialize)]
pub(super) struct Binding {
    enabled: bool,
    accelerator: String,
}
impl ShortcutStateOs {
    pub fn setup<R: Runtime>(
        app: &AppHandle<R>,
        handler: impl Fn(&AppHandle<R>) + Send + Sync + 'static,
    ) -> Self {
        let unavailable = if cfg!(target_os = "linux")
            && (std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v.eq_ignore_ascii_case("wayland"))
                || std::env::var_os("WAYLAND_DISPLAY").is_some())
        {
            Some("Global shortcuts are unavailable on Wayland. Bind Junban --quick-capture in your desktop settings, or use the tray.".into())
        } else {
            app.plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(move |app, _, ev| {
                        if ev.state == ShortcutState::Pressed {
                            handler(app);
                        }
                    })
                    .build(),
            )
            .err()
            .map(|e| format!("Global shortcut service unavailable: {e}"))
        };
        Self {
            unavailable,
            ..Self::default()
        }
    }
    pub fn available(&self) -> bool {
        self.unavailable.is_none()
    }
    pub fn registered(&self) -> bool {
        self.active.is_some()
    }
    pub fn reason(&self) -> Option<&str> {
        self.unavailable.as_deref().or(self.error.as_deref())
    }
    pub async fn load(&mut self, app: &AppHandle, owner: &HostedOwner) {
        if !self.available() {
            return;
        }
        let result = match owner.capture_shortcut().await {
            Ok(pref) => self
                .switch(app, pref.enabled, &pref.accelerator)
                .map(|_| ()),
            Err(e) => Err(e.to_string()),
        };
        self.error = result.err();
    }
    fn switch(
        &mut self,
        app: &AppHandle,
        enabled: bool,
        accelerator: &str,
    ) -> Result<Option<Shortcut>, String> {
        let key: Shortcut = accelerator
            .parse()
            .map_err(|_| "Invalid shortcut".to_string())?;
        let next = enabled.then_some(key);
        let old = self.active;
        if old == next {
            return Ok(old);
        }
        let os = app.global_shortcut();
        if let Some(next) = next {
            os.register(next)
                .map_err(|_| "Shortcut is unavailable or in use".to_string())?;
        }
        if let Some(old) = old
            && let Err(e) = os.unregister(old)
        {
            if let Some(next) = next {
                os.unregister(next)
                    .map_err(|e| format!("Could not roll back shortcut: {e}"))?;
            }
            return Err(format!("Could not release previous shortcut: {e}"));
        }
        self.active = next;
        Ok(old)
    }
    pub async fn set(
        &mut self,
        app: &AppHandle,
        owner: &HostedOwner,
        enabled: bool,
        accelerator: String,
    ) -> Result<Binding, String> {
        if let Some(reason) = &self.unavailable {
            return Err(reason.clone());
        }
        let old = self.switch(app, enabled, &accelerator)?;
        if let Err(e) = owner
            .set_capture_shortcut(enabled, accelerator.clone())
            .await
        {
            if let Err(rollback) = self.switch(
                app,
                old.is_some(),
                &old.map_or_else(|| accelerator.clone(), |s| s.to_string()),
            ) {
                let error = format!("Shortcut was not saved and could not be restored: {rollback}");
                self.error = Some(error.clone());
                return Err(error);
            }
            return Err(format!("Shortcut was not saved: {e}"));
        }
        self.error = None;
        Ok(Binding {
            enabled,
            accelerator,
        })
    }
}

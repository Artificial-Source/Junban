//! Implement native commands for the owning desktop windows. Keep session and
//! gesture checks at this boundary; workspace writes use the HTTP API.

use super::*;
use views::Action;

async fn clicked<'a>(
    desktop: &'a Desktop,
    window: &WebviewWindow,
    action: Action,
) -> Result<MappedMutexGuard<'a, Session>, String> {
    drop(desktop.admit(window, "main").await?);
    desktop.gestures.consume(action).await?;
    desktop.admit(window, "main").await
}

#[tauri::command]
pub(super) async fn desktop_bootstrap(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<String, String> {
    let session = desktop.admit(&window, window.label()).await?;
    session
        .owner
        .bootstrap(window.label(), &session.origin)
        .map(str::to_owned)
        .ok_or_else(|| "The workspace session has ended".into())
}
#[derive(serde::Serialize)]
pub(super) struct Status {
    database_path: PathBuf,
    port: u16,
    platform: &'static str,
    autostart: Option<bool>,
    autostart_error: Option<String>,
    shortcut_registered: bool,
    shortcut_available: bool,
    shortcut_reason: Option<String>,
    plugin_warning: Option<&'static str>,
    update_configured: bool,
}
#[tauri::command]
pub(super) async fn desktop_status(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<Status, String> {
    let session = desktop.admit_owned(&window, "main").await?;
    let database_path = session.profile.join("junban.sqlite3");
    let port = session.owner.address.port();
    let shortcut = desktop.shortcut.lock().await;
    let binary = login::binary(&desktop);
    let (autostart, autostart_error) =
        match off_thread(session, move |_| login::status(&app, &binary)).await? {
            Ok((enabled, reason)) => (Some(enabled), reason.map(String::from)),
            Err(reason) => (None, Some(reason)),
        };
    Ok(Status {
        database_path,
        port,
        platform: std::env::consts::OS,
        autostart,
        autostart_error,
        shortcut_registered: shortcut.registered(),
        shortcut_available: shortcut.available(),
        shortcut_reason: shortcut.reason().map(String::from),
        plugin_warning: (*desktop.installation_blocked.borrow()).then_some(PLUGIN_WARNING),
        update_configured: desktop.update_configured,
    })
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum WindowAction {
    State,
    Minimize,
    ToggleMaximize,
    Drag,
    Close,
    Quit,
    ResizeNorth,
    ResizeNorthEast,
    ResizeEast,
    ResizeSouthEast,
    ResizeSouth,
    ResizeSouthWest,
    ResizeWest,
    ResizeNorthWest,
}

#[tauri::command]
pub(super) async fn desktop_window_action(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    action: WindowAction,
) -> Result<bool, String> {
    let _session = desktop.admit(&window, "main").await?;
    use WindowAction::*;
    use tauri_runtime::ResizeDirection as Edge;
    let main = window.as_ref().window();
    match action {
        State => (),
        Minimize => main.minimize().map_err(err)?,
        ToggleMaximize => {
            if main.is_maximized().map_err(err)? {
                main.unmaximize().map_err(err)?;
            } else {
                main.maximize().map_err(err)?;
            }
        }
        Drag => main.start_dragging().map_err(err)?,
        Close => {
            main.close().map_err(err)?;
            return Ok(false);
        }
        Quit => {
            quit(&app);
            return Ok(false);
        }
        ResizeNorth => main.start_resize_dragging(Edge::North).map_err(err)?,
        ResizeNorthEast => main.start_resize_dragging(Edge::NorthEast).map_err(err)?,
        ResizeEast => main.start_resize_dragging(Edge::East).map_err(err)?,
        ResizeSouthEast => main.start_resize_dragging(Edge::SouthEast).map_err(err)?,
        ResizeSouth => main.start_resize_dragging(Edge::South).map_err(err)?,
        ResizeSouthWest => main.start_resize_dragging(Edge::SouthWest).map_err(err)?,
        ResizeWest => main.start_resize_dragging(Edge::West).map_err(err)?,
        ResizeNorthWest => main.start_resize_dragging(Edge::NorthWest).map_err(err)?,
    }
    main.is_maximized().map_err(err)
}
#[tauri::command]
pub(super) async fn desktop_set_autostart(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    enabled: bool,
) -> Result<bool, String> {
    let s = desktop.admit_owned(&window, "main").await?;
    let binary = login::binary(&desktop);
    let actual = off_thread(s, move |_| {
        login::registration(&app, &binary, Some(enabled))
    })
    .await??;
    if actual == enabled {
        Ok(actual)
    } else {
        Err("The operating system did not apply the login setting".into())
    }
}
#[tauri::command]
pub(super) async fn desktop_set_shortcut(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    enabled: bool,
    accelerator: String,
) -> Result<shortcut::Binding, String> {
    let s = desktop.admit(&window, "main").await?;
    desktop
        .shortcut
        .lock()
        .await
        .set(&app, &s.owner, enabled, accelerator)
        .await
}
#[tauri::command]
pub(super) async fn desktop_copy_token(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    drop(clicked(&desktop, &window, Action::Copy).await?);
    // Move the owner admission to the UI thread, not a token snapshot. The
    // renderer receives only success/failure. GTK owns Wayland selections.
    let session = desktop.session.clone().lock_owned().await;
    let app = window.app_handle().clone();
    let (send, receive) = oneshot::channel();
    window
        .clone()
        .run_on_main_thread(move || {
            let state = app.state::<Desktop>();
            let result = (|| {
                let live = session.as_ref().ok_or("Workspace is closed")?;
                if !state.running()
                    || !window.is_focused().map_err(err)?
                    || !window.url().is_ok_and(|u| {
                        views::document(window.label(), &u, live.owner.address.port())
                    })
                {
                    return Err("Copy requires the active Junban window".into());
                }
                live.owner
                    .copy_access_token(|text| state.clipboard.copy_from_window(&window, text))
                    .map_err(err)
            })();
            let _ = send.send(result);
        })
        .map_err(err)?;
    receive.await.map_err(err)?
}
#[tauri::command]
pub(super) async fn desktop_rotate_token(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    clicked(&desktop, &window, Action::Rotate)
        .await?
        .owner
        .rotate_access_token()
        .await
        .map_err(err)
}
#[tauri::command]
pub(super) async fn desktop_open_capture(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    let s = desktop.admit(&window, "main").await?;
    views::open(&app, &s, Launch::Capture).map_err(err)
}
#[tauri::command]
pub(super) async fn desktop_hide_capture(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    let _s = desktop.admit(&window, "capture").await?;
    window.hide().map_err(err)?;
    show_main_if_unreachable(window.app_handle());
    Ok(())
}
#[tauri::command]
pub(super) async fn desktop_quit(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    let _s = desktop.admit(&window, window.label()).await?;
    if !window.is_focused().map_err(err)? {
        return Err("Quit requires the focused Junban window".into());
    }
    quit(window.app_handle());
    Ok(())
}
#[tauri::command]
pub(super) async fn desktop_recovered_capture_draft(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<Option<String>, String> {
    let s = desktop.admit_owned(&window, "capture").await?;
    off_thread(s, |s| draft::read(&s.profile))
        .await?
        .map_err(err)
}
#[tauri::command]
pub(super) async fn desktop_clear_recovered_capture_draft(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    let s = desktop.admit_owned(&window, "capture").await?;
    off_thread(s, |s| draft::clear(&s.profile))
        .await?
        .map_err(err)
}
#[tauri::command]
pub(super) async fn desktop_trusted_gesture(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    proof: String,
    action: String,
    link: Option<String>,
) -> Result<(), String> {
    let s = desktop.admit(&window, "main").await?;
    if s.proof != proof || !window.is_visible().map_err(err)? {
        return Err("Not a trusted main-window action".into());
    }
    match (action.as_str(), link) {
        ("voice", None) => desktop.gestures.record(Action::Voice),
        ("download", None) => desktop.gestures.record(Action::Download),
        ("copy-token", None) => desktop.gestures.record(Action::Copy),
        ("rotate-token", None) => desktop.gestures.record(Action::Rotate),
        ("install-update", None) => desktop.gestures.record(Action::Install),
        ("link", Some(link)) => return views::open_external(&link),
        _ => return Err("Unknown main-window action".into()),
    }
    Ok(())
}
#[tauri::command]
pub(super) async fn desktop_voice_session(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    active: bool,
) -> Result<(), String> {
    if active {
        let s = clicked(&desktop, &window, Action::Voice).await?;
        if s.owner.mode != junban_server::OwnerMode::Normal || !window.is_visible().map_err(err)? {
            return Err("Voice is unavailable in this window".into());
        }
        *desktop.voice.lock().expect("voice lock") =
            Some(Instant::now() + Duration::from_secs(3600));
    } else {
        let _s = desktop.admit(&window, "main").await?;
        desktop.voice.lock().expect("voice lock").take();
        window
            .eval("window.dispatchEvent(new Event('junban:voice-stopped'))")
            .map_err(err)?;
    }
    Ok(())
}
#[tauri::command]
pub(super) async fn desktop_admit_microphone(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    let _s = desktop.admit(&window, "main").await?;
    if window.is_visible().map_err(err)?
        && desktop
            .voice
            .lock()
            .expect("voice lock")
            .is_some_and(|t| t > Instant::now())
    {
        Ok(())
    } else {
        Err("Start voice input in the main window first".into())
    }
}
#[tauri::command]
pub(super) async fn desktop_prepare_download(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    filename: String,
) -> Result<(), String> {
    let prepared = async {
        let _s = clicked(&desktop, &window, Action::Download).await?;
        desktop
            .downloads
            .lock()
            .expect("download lock")
            .prepare(&filename)
    };
    DownloadFailure::Authorizing.report(prepared.await)
}
#[tauri::command]
pub(super) async fn desktop_bind_download(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    filename: String,
    url: String,
) -> Result<bool, String> {
    let bound = async {
        let s = desktop.admit(&window, "main").await?;
        desktop.downloads.lock().expect("download lock").bind(
            &s.origin,
            &filename,
            Url::parse(&url).map_err(err)?,
        )?;
        // WebKitGTK treats an anchor to a blob as top-level navigation before
        // consulting its download policy. Keep navigation denied and start the
        // exact authorized download on its originating WebView instead.
        #[cfg(target_os = "linux")]
        window
            .with_webview(move |web| {
                use webkit2gtk::{DownloadExt, WebViewExt};
                if let Some(download) = web.inner().download_uri(&url) {
                    download.connect_failed(|_, error| {
                        eprintln!("{}", DownloadFailure::webview(error));
                    });
                }
            })
            .map_err(err)?;
        Ok::<_, String>(cfg!(target_os = "linux"))
    };
    DownloadFailure::Binding.report(bound.await)
}
#[tauri::command]
pub(super) async fn desktop_finish_download(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    url: String,
) -> Result<String, String> {
    let finished = async {
        drop(desktop.admit(&window, "main").await?);
        let url = Url::parse(&url).map_err(err)?;
        let mut receipt = desktop
            .downloads
            .lock()
            .expect("download lock")
            .receipt(&url)?;
        if let Ok(done) = tokio::time::timeout(Duration::from_secs(10), &mut receipt).await {
            return done.map_err(|_| "Download was cancelled")?;
        }
        if desktop
            .downloads
            .lock()
            .expect("download lock")
            .cancel_if_not_started(&url)
        {
            return Err("The webview did not start the download. Try downloading again.".into());
        }
        tokio::time::timeout(Duration::from_secs(900), receipt)
            .await
            .map_err(|_| "Download timed out")?
            .map_err(|_| "Download was cancelled")?
    };
    DownloadFailure::Saving.report(finished.await)
}

enum DownloadFailure {
    Authorizing,
    Binding,
    Saving,
    #[cfg(target_os = "linux")]
    Webview {
        domain: &'static str,
        code: &'static str,
    },
}

impl DownloadFailure {
    fn report<T>(self, result: Result<T, String>) -> Result<T, String> {
        result.inspect_err(|_| eprintln!("{self}"))
    }

    #[cfg(target_os = "linux")]
    fn webview(error: &webkit2gtk::Error) -> Self {
        use webkit2gtk::DownloadError;

        let (domain, code) = match error.kind::<DownloadError>() {
            Some(DownloadError::Network) => ("WebKitDownloadError", "network"),
            Some(DownloadError::CancelledByUser) => ("WebKitDownloadError", "cancelled-by-user"),
            Some(DownloadError::Destination) => ("WebKitDownloadError", "destination"),
            // WebKit reports a missing blob under its own domain, not DownloadError.
            None if error.domain().as_str() == "WebKitBlobResource" && error.code() == 1 => {
                ("WebKitBlobResource", "1")
            }
            _ => ("unknown", "unknown"),
        };
        Self::Webview { domain, code }
    }
}

impl std::fmt::Display for DownloadFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let (stage, domain, code) = match self {
            Self::Authorizing => ("authorizing", "junban", "failed"),
            Self::Binding => ("binding", "junban", "failed"),
            Self::Saving => ("saving", "junban", "failed"),
            #[cfg(target_os = "linux")]
            Self::Webview { domain, code } => ("webview", *domain, *code),
        };
        write!(
            f,
            "Junban download: stage={stage} domain={domain} code={code}"
        )
    }
}

#[tauri::command]
pub(super) async fn desktop_restart(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    drop(desktop.admit(&window, "main").await?);
    transition(&app, Next::Restart).await
}
#[tauri::command]
pub(super) async fn desktop_check_update(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<Option<updates::Offer>, String> {
    drop(desktop.admit(&window, "main").await?);
    let mut offer = desktop
        .offer
        .try_lock()
        .map_err(|_| "An update operation is already in progress")?;
    updates::check(&app, &mut offer).await
}
#[tauri::command]
pub(super) async fn desktop_install_update(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    drop(clicked(&desktop, &window, Action::Install).await?);
    let mut offer = desktop
        .offer
        .try_lock()
        .map_err(|_| "An update operation is already in progress")?;
    let selected = offer
        .take()
        .ok_or("Check for an update before installing")?;
    let bytes = updates::verified(&selected).await?;
    transition(&app, Next::Install(Box::new(selected), bytes)).await
}

#[cfg(test)]
mod tests {
    use super::DownloadFailure;

    #[test]
    fn download_diagnostics_name_only_the_failed_command_stage() {
        for (failure, stage) in [
            (DownloadFailure::Authorizing, "authorizing"),
            (DownloadFailure::Binding, "binding"),
            (DownloadFailure::Saving, "saving"),
        ] {
            assert_eq!(
                failure.to_string(),
                format!("Junban download: stage={stage} domain=junban code=failed")
            );
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn download_diagnostics_allowlist_webview_domains_and_codes_not_messages() {
        use webkit2gtk::{DownloadError, Error, glib::Quark};

        let private = "file:///private/export\nsensitive content";
        let blob = Quark::from_str("WebKitBlobResource");
        for (error, expected) in [
            (
                Error::new(DownloadError::Destination, private),
                "domain=WebKitDownloadError code=destination",
            ),
            (
                Error::with_domain(blob, 1, private),
                "domain=WebKitBlobResource code=1",
            ),
            (
                Error::with_domain(blob, 42, private),
                "domain=unknown code=unknown",
            ),
            (
                Error::with_domain(Quark::from_str("private-source"), 1, private),
                "domain=unknown code=unknown",
            ),
        ] {
            assert_eq!(
                DownloadFailure::webview(&error).to_string(),
                format!("Junban download: stage=webview {expected}")
            );
        }
    }
}

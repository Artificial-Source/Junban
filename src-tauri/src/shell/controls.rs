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
    autostart: bool,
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
    let session = desktop.admit(&window, "main").await?;
    let shortcut = desktop.shortcut.lock().await;
    Ok(Status {
        database_path: session.profile.join("junban.sqlite3"),
        port: session.owner.address.port(),
        autostart: login::registration(&app, &desktop, None)?,
        shortcut_available: shortcut.available(),
        shortcut_reason: shortcut.reason().map(String::from),
        plugin_warning: (*desktop.installation_blocked.borrow()).then_some(PLUGIN_WARNING),
        update_configured: desktop.update_configured,
    })
}
#[tauri::command]
pub(super) async fn desktop_set_autostart(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    enabled: bool,
) -> Result<bool, String> {
    let _s = desktop.admit(&window, "main").await?;
    let actual = login::registration(&app, &desktop, Some(enabled))?;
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
    let s = clicked(&desktop, &window, Action::Copy).await?;
    s.owner
        .copy_access_token(|secret| desktop.clipboard.copy(secret))
        .map_err(err)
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
    window.hide().map_err(err)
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
    let _s = clicked(&desktop, &window, Action::Download).await?;
    desktop
        .downloads
        .lock()
        .expect("download lock")
        .prepare(filename)
}
#[tauri::command]
pub(super) async fn desktop_bind_download(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    filename: String,
    url: String,
) -> Result<bool, String> {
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
            use webkit2gtk::WebViewExt;
            let _ = web.inner().download_uri(&url);
        })
        .map_err(err)?;
    Ok(cfg!(target_os = "linux"))
}
#[tauri::command]
pub(super) async fn desktop_finish_download(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    url: String,
) -> Result<String, String> {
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

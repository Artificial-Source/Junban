use junban_server::{HostedConfig, HostedOwner, default_profile_dir};
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{
    AppHandle, Manager, RunEvent, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    ipc::CapabilityBuilder, webview::NewWindowResponse,
};
use tokio::sync::Mutex;

#[derive(Default)]
struct Desktop {
    owner: Mutex<Option<HostedOwner>>,
    exiting: AtomicU8,
}

fn boot_document(window: &WebviewWindow) -> bool {
    window.label() == "boot" && window.url().is_ok_and(|url| is_boot_url(&url))
}

fn is_boot_url(url: &Url) -> bool {
    let authority = if cfg!(windows) {
        ("http", Some("tauri.localhost"))
    } else {
        ("tauri", Some("localhost"))
    };
    // Tauri strips index.html. Custom-scheme URLs, unlike HTTP, can have
    // an empty path when there is no trailing slash (tauri://localhost).
    (url.scheme(), url.host_str()) == authority
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(url.path(), "" | "/" | "/index.html")
}

#[tauri::command]
async fn retry_start(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), String> {
    if !boot_document(&window) {
        return Err("Not the startup window".into());
    }
    let mut slot = desktop.owner.lock().await;
    if slot.is_some() || desktop.exiting.load(Ordering::Acquire) != 0 {
        return Err("Junban is already starting or stopping".into());
    }
    let web = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("dist");
    let owner = HostedOwner::start(HostedConfig {
        profile_dir: default_profile_dir(),
        bind: ([127, 0, 0, 1], 4219).into(),
        web_dir: Some(web),
        desktop: true,
        additional_hosts: Vec::new(),
        presenter: None,
    })
    .await
    .map_err(|e| e.to_string())?;
    let opened = open_main(&app, &owner);
    if let Err(error) = opened {
        owner.shutdown().await.map_err(|e| e.to_string())?;
        return Err(error.to_string());
    }
    *slot = Some(owner);
    window.hide().map_err(|e| e.to_string())
}

fn open_main(app: &AppHandle, owner: &HostedOwner) -> tauri::Result<()> {
    let address = Url::parse(&format!("http://{}/", owner.address))
        .expect("socket address is a URL authority");
    let origin = address.origin();
    app.add_capability(
        CapabilityBuilder::new(format!("workspace-{}", owner.instance_id))
            .webview("main")
            .remote(format!("{}/*", origin.ascii_serialization()))
            .local(false)
            .permission("allow-desktop-bootstrap"),
    )?;
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(address))
        .title("Junban")
        .inner_size(1200.0, 800.0)
        .min_inner_size(800.0, 600.0)
        .on_navigation(move |url| {
            url.origin() == origin && url.username().is_empty() && url.password().is_none()
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    Ok(())
}

#[tauri::command]
async fn desktop_bootstrap(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<String, String> {
    let origin = window
        .url()
        .map_err(|e| e.to_string())?
        .origin()
        .ascii_serialization();
    desktop
        .owner
        .lock()
        .await
        .as_ref()
        .and_then(|owner| owner.bootstrap(window.label(), &origin))
        .map(str::to_owned)
        .ok_or_else(|| "Not an owned workspace".into())
}

#[tauri::command]
fn quit_startup(window: WebviewWindow) -> Result<(), String> {
    if !boot_document(&window) {
        return Err("Not the startup window".into());
    }
    window.app_handle().exit(0);
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().skip(1).any(|arg| arg == "--hidden")
                && let Some(window) = app
                    .get_webview_window("main")
                    .or_else(|| app.get_webview_window("boot"))
            {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .manage(Desktop::default())
        .invoke_handler(tauri::generate_handler![
            retry_start,
            quit_startup,
            desktop_bootstrap
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                window.app_handle().exit(0);
            }
        })
        .build(tauri::generate_context!())
        .expect("could not initialize Junban desktop")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, .. } = event {
                let desktop = app.state::<Desktop>();
                if desktop.exiting.load(Ordering::Acquire) == 2 {
                    return;
                }
                api.prevent_exit();
                if desktop
                    .exiting
                    .compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire)
                    .is_ok()
                {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let desktop = app.state::<Desktop>();
                        let mut slot = desktop.owner.lock().await;
                        for window in app.webview_windows().into_values() {
                            if let Err(error) = window.destroy() {
                                eprintln!("could not close Junban window: {error}");
                            }
                        }
                        if let Some(owner) = slot.take()
                            && let Err(error) = owner.shutdown().await
                        {
                            eprintln!("owner shutdown: {error}");
                        }
                        desktop.exiting.store(2, Ordering::Release);
                        app.exit(0);
                    });
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedded_index_is_local_even_when_the_protocol_has_no_trailing_slash() {
        let origin = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        for path in ["", "/", "/index.html"] {
            assert!(is_boot_url(
                &Url::parse(&format!("{origin}{path}")).unwrap()
            ));
        }
        for other in [
            "http://127.0.0.1:4219",
            "https://example.org/",
            "tauri://localhost/foreign.html",
            "tauri://example.org/",
        ] {
            assert!(!is_boot_url(&Url::parse(other).unwrap()));
        }
    }
}

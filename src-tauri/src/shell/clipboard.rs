//! Use the native clipboard for explicit copy actions; selection data must
//! remain available to a later paste in another process.

use std::{io, sync::Mutex};

/// X11 transfers the selection on demand, often well after Copy has returned.
#[derive(Default)]
pub(super) struct Clipboard(Mutex<Option<arboard::Clipboard>>);
impl Clipboard {
    pub fn copy_from_window(&self, _window: &tauri::WebviewWindow, text: &str) -> io::Result<()> {
        #[cfg(target_os = "linux")]
        {
            use gtk::prelude::*;
            let widget = _window.gtk_window().map_err(io::Error::other)?;
            if widget.display().type_().name() == "GdkWaylandDisplay" {
                return wayland_selection(&widget.clipboard(&gtk::gdk::SELECTION_CLIPBOARD), text);
            }
        }
        self.copy(text)
    }
    pub fn copy(&self, text: &str) -> io::Result<()> {
        let mut slot = self.0.lock().expect("clipboard lock");
        if slot.is_none() {
            *slot = Some(arboard::Clipboard::new().map_err(io::Error::other)?);
        }
        slot.as_mut()
            .expect("initialized clipboard")
            .set_text(text)
            .map_err(io::Error::other)
    }
}
#[cfg(target_os = "linux")]
fn wayland_selection(selection: &gtk::Clipboard, text: &str) -> io::Result<()> {
    // Core wl_data_device uses the focused GTK seat's input serial. This
    // works without XWayland or a compositor-specific data-control protocol.
    let targets = ["UTF8_STRING", "text/plain;charset=utf-8", "text/plain"]
        .map(|mime| gtk::TargetEntry::new(mime, gtk::TargetFlags::empty(), 0));
    let text = text.to_owned();
    if selection.set_with_data(&targets, move |_, data, _| {
        data.set_text(&text);
    }) {
        Ok(())
    } else {
        Err(io::Error::other(
            "The compositor did not accept clipboard ownership",
        ))
    }
}
#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    #[test]
    #[ignore = "run inside a fresh Xvfb server with xsel, never on the user's clipboard"]
    fn delayed_cross_process_paste_after_copy_returns() {
        assert_eq!(
            std::env::var("JUNBAN_TEST_CLIPBOARD").as_deref(),
            Ok("isolated")
        );
        let clipboard = Clipboard::default();
        clipboard.copy("synthetic-junban-paste").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(250));
        let paste = std::process::Command::new("xsel")
            .args(["--clipboard", "--output"])
            .output()
            .unwrap();
        assert!(paste.status.success());
        assert_eq!(paste.stdout, b"synthetic-junban-paste");
    }
}

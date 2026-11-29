use std::{io, sync::Mutex};

/// X11 transfers the selection on demand, often well after Copy has returned.
#[derive(Default)]
pub(super) struct Clipboard(Mutex<Option<arboard::Clipboard>>);
impl Clipboard {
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

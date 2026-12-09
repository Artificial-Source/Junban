//! A restore retires the old capture document and its scoped credential. Only
//! unsent input text crosses that boundary; submission IDs never do.
use super::{Session, err, views};
use serde::{Deserialize, Serialize};
use std::{io, path::Path};
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedDraft {
    text: String,
}

const FILE: &str = "recovered-capture-draft.json";

pub(super) fn read(profile: &Path) -> io::Result<Option<String>> {
    let path = profile.join(FILE);
    let file = match std::fs::symlink_metadata(&path) {
        Ok(m) if m.is_file() => std::fs::File::open(path)?,
        Ok(_) => return Err(io::Error::other("Not a regular Junban draft file")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let draft: SavedDraft = serde_json::from_reader(io::BufReader::new(file))?;
    Ok(Some(draft.text))
}

pub(super) fn clear(profile: &Path) -> io::Result<()> {
    match junban_storage::remove_private_file_durable(&profile.join(FILE)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub(super) async fn preserve(app: &AppHandle, session: &Session) -> Result<(), String> {
    let Some(window) = app.get_webview_window("capture") else {
        return Ok(());
    };
    if !views::document(
        "capture",
        &window.url().map_err(err)?,
        session.owner.address.port(),
    ) {
        return Ok(());
    }
    // Inspect only the known input, never JS storage, a token, or a pending
    // request. Stop edits in the same renderer turn that snapshots the value.
    let (send, mut recv) = tokio::sync::mpsc::channel(1);
    window.eval_with_callback("(() => { const input = document.getElementById('capture-draft'); if (!(input instanceof HTMLInputElement)) return null; input.readOnly = true; return input.value; })()", move |value| { let _ = send.try_send(value); }).map_err(err)?;
    let reply = tokio::time::timeout(std::time::Duration::from_secs(5), recv.recv())
        .await
        .ok()
        .flatten()
        .ok_or("Could not read the pending Quick Capture draft. Its window was not closed.")?;
    if let Some(text) = serde_json::from_str::<Option<String>>(&reply).map_err(err)?
        && !text.is_empty()
    {
        let path = session.profile.join(FILE);
        tokio::task::spawn_blocking(move || {
            let bytes = serde_json::to_vec(&SavedDraft { text })?;
            junban_storage::atomic_replace_private_file(&path, &bytes)
        })
        .await
        .map_err(err)?
        .map_err(|e| {
            format!("Could not preserve Quick Capture text. Its window was not closed: {e}")
        })?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovered_draft_reads_exact_text_and_clears_once() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()).unwrap(), None);
        std::fs::write(dir.path().join(FILE), r#"{"text":"  buy milk\n"}"#).unwrap();
        assert_eq!(read(dir.path()).unwrap().as_deref(), Some("  buy milk\n"));
        clear(dir.path()).unwrap();
        assert_eq!(read(dir.path()).unwrap(), None);
        clear(dir.path()).unwrap();
    }
    #[test]
    fn malformed_or_non_file_drafts_are_errors_and_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        for bad in ["not json", r#"{"text":"x","extra":1}"#, ""] {
            std::fs::write(&path, bad).unwrap();
            assert!(read(dir.path()).is_err(), "{bad:?}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), bad);
        }
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(read(dir.path()).is_err());
    }
}

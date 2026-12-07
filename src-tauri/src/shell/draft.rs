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

#[cfg(target_os = "linux")]
pub(super) fn absent(profile: &Path) -> bool {
    // Eviction needs absence, not the saved text. A malformed file, dangling
    // link or permission failure is not proof that recovery is finished.
    matches!(std::fs::symlink_metadata(profile.join(FILE)), Err(e) if e.kind() == io::ErrorKind::NotFound)
}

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

use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::Url;
use tempfile::TempDir;
use tokio::sync::oneshot;

type Receipt = Result<String, String>;
#[derive(Default)]
pub(super) struct Downloads {
    prepared: Option<(String, Instant)>,
    bound: Option<Bound>,
    receipt: Option<(Url, oneshot::Receiver<Receipt>)>,
}
struct Bound {
    url: Url,
    filename: String,
    expires: Instant,
    stage: Option<TempDir>,
    done: oneshot::Sender<Receipt>,
}
impl Downloads {
    pub fn prepare(&mut self, filename: String) -> Result<(), String> {
        if !matches!(
            filename.as_str(),
            "junban-tasks.json" | "junban-tasks.csv" | "junban-tasks.md" | "junban.junban-backup"
        ) {
            return Err("Unsupported export filename".into());
        }
        if self
            .bound
            .as_ref()
            .is_some_and(|b| b.expires > Instant::now())
        {
            return Err("Finish the current download first".into());
        }
        self.bound = None;
        self.receipt = None;
        self.prepared = Some((filename, Instant::now() + Duration::from_secs(900)));
        Ok(())
    }
    pub fn bind(&mut self, origin: &str, filename: &str, url: Url) -> Result<(), String> {
        // Only accept the opaque UUID returned by URL.createObjectURL in this document.
        if !url
            .as_str()
            .strip_prefix("blob:")
            .and_then(|s| s.strip_prefix(origin))
            .and_then(|s| s.strip_prefix('/'))
            .is_some_and(|id| id.len() == 36 && uuid::Uuid::try_parse(id).is_ok())
            || !self
                .prepared
                .as_ref()
                .is_some_and(|(name, until)| name == filename && *until > Instant::now())
        {
            return Err("This export is not authorized. Click Download again.".into());
        }
        self.prepared.take();
        let (tx, rx) = oneshot::channel();
        self.receipt = Some((url.clone(), rx));
        self.bound = Some(Bound {
            url,
            filename: filename.into(),
            expires: Instant::now() + Duration::from_secs(10),
            stage: None,
            done: tx,
        });
        Ok(())
    }
    pub fn requested(&mut self, url: &Url, downloads: &Path) -> Option<PathBuf> {
        let bound = self
            .bound
            .as_mut()
            .filter(|b| &b.url == url && b.expires > Instant::now() && b.stage.is_none())?;
        let mut builder = tempfile::Builder::new();
        builder.prefix(".junban-export-");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        match builder.tempdir_in(downloads) {
            Ok(dir) => {
                let path = dir.path().join("payload");
                bound.stage = Some(dir);
                bound.expires = Instant::now() + Duration::from_secs(900);
                Some(path)
            }
            Err(_) => {
                let _ = self
                    .bound
                    .take()?
                    .done
                    .send(Err("Cannot write to your Downloads folder".into()));
                None
            }
        }
    }
    pub fn finished(&mut self, url: &Url, success: bool) {
        if self.bound.as_ref().is_none_or(|b| &b.url != url) {
            return;
        }
        let b = self.bound.take().expect("matched download");
        let result = if let Some(stage) = b.stage.filter(|_| success) {
            publish(stage.path(), &b.filename)
                .map_err(|e| format!("Could not save the export: {e}"))
        } else {
            Err("The download did not complete".into())
        };
        let _ = b.done.send(result);
    }
    pub fn cancel_if_not_started(&mut self, url: &Url) -> bool {
        self.bound
            .take_if(|b| &b.url == url && b.stage.is_none())
            .is_some()
    }
    pub fn receipt(&mut self, url: &Url) -> Result<oneshot::Receiver<Receipt>, String> {
        self.receipt
            .take_if(|(bound, _)| bound == url)
            .map(|(_, rx)| rx)
            .ok_or_else(|| "No matching download".into())
    }
}
fn publish(stage: &Path, filename: &str) -> io::Result<String> {
    let file = stage.join("payload");
    let meta = file.symlink_metadata()?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(io::Error::other("empty or invalid export"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600))?;
    }
    fs::OpenOptions::new().write(true).open(&file)?.sync_all()?;
    let dir = stage.parent().expect("private stage in Downloads");
    let (stem, ext) = filename.rsplit_once('.').expect("approved filename");
    for n in 0..10000 {
        let name = if n == 0 {
            filename.into()
        } else {
            format!("{stem} ({n}).{ext}")
        };
        match junban_storage::publish_private_artifact(&file, &dir.join(&name), false) {
            Ok(()) => return Ok(name),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("too many files with that name"))
}
#[cfg(test)]
mod tests {
    use super::*;
    const ORIGIN: &str = "http://127.0.0.1:4219";
    const NAME: &str = "junban.junban-backup";
    fn url(origin: &str) -> Url {
        Url::parse(&format!("blob:{origin}/{}", uuid::Uuid::new_v4())).unwrap()
    }
    #[tokio::test]
    async fn complete_backup_is_published_without_replacing_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(NAME), b"previous").unwrap();
        let mut d = Downloads::default();
        let blob = url(ORIGIN);
        d.prepare(NAME.into()).unwrap();
        assert!(d.bind(ORIGIN, NAME, url("http://localhost:4219")).is_err());
        d.bind(ORIGIN, NAME, blob.clone()).unwrap();
        assert!(d.requested(&url(ORIGIN), dir.path()).is_none());
        let stage = d.requested(&blob, dir.path()).unwrap();
        fs::write(&stage, b"complete backup bytes").unwrap();
        d.finished(&blob, true); // WK supplies no final path.
        let name = d.receipt(&blob).unwrap().await.unwrap().unwrap();
        assert_eq!(name, "junban (1).junban-backup");
        assert_eq!(
            fs::read(dir.path().join(name)).unwrap(),
            b"complete backup bytes"
        );
        assert_eq!(fs::read(dir.path().join(NAME)).unwrap(), b"previous");
        assert!(!stage.exists());
    }
    #[tokio::test]
    async fn failed_download_removes_partial_file_and_rejects_receipt() {
        let dir = tempfile::tempdir().unwrap();
        let mut d = Downloads::default();
        let blob = url(ORIGIN);
        assert!(d.prepare("../secrets".into()).is_err());
        d.prepare(NAME.into()).unwrap();
        d.bind(ORIGIN, NAME, blob.clone()).unwrap();
        fs::write(d.requested(&blob, dir.path()).unwrap(), b"partial").unwrap();
        let receipt = d.receipt(&blob).unwrap();
        d.finished(&blob, false);
        assert!(receipt.await.unwrap().is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}

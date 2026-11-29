use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::Url;
use tokio::sync::oneshot;

type Receipt = Result<String, String>;
#[derive(Default)]
pub(super) struct Downloads {
    prepared: Option<(String, Instant)>,
    bound: Option<Bound>,
    receipt: Option<(Url, oneshot::Receiver<Receipt>)>,
    publishing: Option<tauri::async_runtime::JoinHandle<()>>,
}
struct Bound {
    url: Url,
    filename: String,
    expires: Instant,
    stage: Option<Stage>,
    done: oneshot::Sender<Receipt>,
}
struct Stage(PathBuf);
impl Stage {
    fn new(downloads: &Path) -> io::Result<Self> {
        let stage = downloads.join(format!(".junban-export-{}", uuid::Uuid::new_v4()));
        // Install owner-only inheritable permissions *before* a webview writes
        // any backup bytes, including when Downloads is redirected/shared.
        junban_storage::create_private_directory(&stage)?;
        Ok(Self(stage))
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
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
            || self
                .publishing
                .as_ref()
                .is_some_and(|job| !job.inner().is_finished())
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
        match Stage::new(downloads) {
            Ok(dir) => {
                let path = dir.0.join("payload");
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
        self.finish_using(url, success, publish);
    }
    fn finish_using(
        &mut self,
        url: &Url,
        success: bool,
        save: impl FnOnce(&Path, &str) -> io::Result<String> + Send + 'static,
    ) {
        let Some(bound) = self.bound.take_if(|b| b.url == *url) else {
            return;
        };
        self.publishing = Some(tauri::async_runtime::spawn_blocking(move || {
            let result = if let Some(stage) = bound.stage.filter(|_| success) {
                save(&stage.0, &bound.filename)
                    .map_err(|e| format!("Could not save the export: {e}"))
            } else {
                Err("The download did not complete".into())
            };
            let _ = bound.done.send(result);
        }));
    }
    pub fn cancel_pending(&mut self) {
        self.prepared = None;
        self.bound = None;
        self.receipt = None;
    }
    pub fn drain(&mut self) -> Option<tauri::async_runtime::JoinHandle<()>> {
        self.cancel_pending();
        self.publishing.take()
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
    junban_storage::restrict_private_file(&file)?;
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
    #[cfg(windows)]
    #[tokio::test]
    async fn shared_downloads_do_not_expose_staged_or_published_backups() {
        fn acl(path: &Path, script: &str) {
            let result = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", script])
                .env("JUNBAN_TEST_PATH", path)
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
        }
        const CHECK: &str = r#"$ErrorActionPreference='Stop'; $a=Get-Acl -LiteralPath $env:JUNBAN_TEST_PATH; $rules=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])); if ($rules.Count -eq 0 -or @($rules | Where-Object {$_.IdentityReference.Value -notin @('S-1-3-4',[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value)}).Count) {throw 'non-private backup ACL'}"#;
        let dir = tempfile::tempdir().unwrap();
        acl(
            dir.path(),
            r#"$ErrorActionPreference='Stop'; $a=Get-Acl -LiteralPath $env:JUNBAN_TEST_PATH; $a.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new([System.Security.Principal.SecurityIdentifier]::new('S-1-1-0'),'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')); Set-Acl -LiteralPath $env:JUNBAN_TEST_PATH -AclObject $a"#,
        );
        let blob = url(ORIGIN);
        let mut d = Downloads::default();
        d.prepare(NAME.into()).unwrap();
        d.bind(ORIGIN, NAME, blob.clone()).unwrap();
        let path = d.requested(&blob, dir.path()).unwrap();
        acl(path.parent().unwrap(), CHECK);
        fs::write(&path, b"private backup").unwrap();
        acl(&path, CHECK);
        d.finished(&blob, true);
        let name = d.receipt(&blob).unwrap().await.unwrap().unwrap();
        acl(&dir.path().join(&name), CHECK);
        acl(
            &dir.path().join(name),
            r#"$ErrorActionPreference='Stop'; if (!(Get-Acl -LiteralPath $env:JUNBAN_TEST_PATH).AreAccessRulesProtected) {throw 'published ACL is not protected'}"#,
        );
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
    async fn outstanding_publication_is_joined_even_if_the_document_navigates() {
        let dir = tempfile::tempdir().unwrap();
        let mut d = Downloads::default();
        let blob = url(ORIGIN);
        d.prepare(NAME.into()).unwrap();
        d.bind(ORIGIN, NAME, blob.clone()).unwrap();
        fs::write(d.requested(&blob, dir.path()).unwrap(), b"backup").unwrap();
        let mut receipt = d.receipt(&blob).unwrap();
        let (release, wait) = std::sync::mpsc::channel();
        d.finish_using(&blob, true, move |stage, name| {
            wait.recv().unwrap();
            publish(stage, name)
        });
        assert!(matches!(
            receipt.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        d.cancel_pending();
        assert!(d.prepare(NAME.into()).is_err());
        let joining = d.drain().unwrap();
        assert!(!joining.inner().is_finished());
        release.send(()).unwrap();
        joining.await.unwrap();
        assert_eq!(receipt.await.unwrap().unwrap(), NAME);
        assert_eq!(fs::read(dir.path().join(NAME)).unwrap(), b"backup");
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

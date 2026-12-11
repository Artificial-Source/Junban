//! Bind a prepared filename to one webview download and publish completed
//! private staging data without replacing an existing destination.

use junban_app::ExportFormat;
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::Url;
use tokio::sync::oneshot;

type Receipt = Result<String, String>;
/// The only names the renderer may save: the task exports the application
/// serves, plus the backup the desktop stores under a fixed name.
const BACKUP_FILE: &str = "junban.junban-backup";
const APPROVED_NAMES: [&str; 4] = [
    ExportFormat::Json.file_name(),
    ExportFormat::Csv.file_name(),
    ExportFormat::Markdown.file_name(),
    BACKUP_FILE,
];
#[derive(Default)]
pub(super) struct Downloads {
    prepared: Option<(&'static str, Instant)>,
    bound: Option<Bound>,
    receipt: Option<(Url, oneshot::Receiver<Receipt>)>,
    publishing: Option<tauri::async_runtime::JoinHandle<()>>,
}
struct Bound {
    url: Url,
    filename: &'static str,
    expires: Instant,
    stage: Option<Stage>,
    done: oneshot::Sender<Receipt>,
}
struct Stage {
    directory: PathBuf,
    #[cfg(windows)]
    downloads: PathBuf,
}
impl Stage {
    fn new(downloads: &Path, #[cfg(windows)] private_root: &Path) -> io::Result<Self> {
        #[cfg(not(windows))]
        let private_root = downloads;
        let directory = private_root.join(format!(".junban-export-{}", uuid::Uuid::new_v4()));
        // WebView2 opens a pathname. Keep it under app-local data, not a
        // redirected Downloads directory that may allow others to replace children.
        #[cfg(windows)]
        junban_storage::create_private_export_stage(&directory)?;
        #[cfg(not(windows))]
        junban_storage::create_private_directory(&directory)?;
        Ok(Self {
            directory,
            #[cfg(windows)]
            downloads: downloads.to_owned(),
        })
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}
impl Downloads {
    pub fn prepare(&mut self, filename: &str) -> Result<(), String> {
        let Some(filename) = APPROVED_NAMES.into_iter().find(|name| *name == filename) else {
            return Err("Unsupported export filename".into());
        };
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
        let blob_url = url
            .as_str()
            .strip_prefix("blob:")
            .and_then(|s| s.strip_prefix(origin))
            .and_then(|s| s.strip_prefix('/'))
            .is_some_and(|id| id.len() == 36 && uuid::Uuid::try_parse(id).is_ok());
        let Some((filename, _)) = self
            .prepared
            .take_if(|(name, until)| blob_url && *name == filename && *until > Instant::now())
        else {
            return Err("This export is not authorized. Click Download again.".into());
        };
        let (tx, rx) = oneshot::channel();
        self.receipt = Some((url.clone(), rx));
        self.bound = Some(Bound {
            url,
            filename,
            expires: Instant::now() + Duration::from_secs(10),
            stage: None,
            done: tx,
        });
        Ok(())
    }
    pub fn requested(
        &mut self,
        url: &Url,
        downloads: &Path,
        #[cfg(windows)] private_root: &Path,
    ) -> Option<PathBuf> {
        let bound = self
            .bound
            .as_mut()
            .filter(|b| &b.url == url && b.expires > Instant::now() && b.stage.is_none())?;
        match Stage::new(
            downloads,
            #[cfg(windows)]
            private_root,
        ) {
            Ok(stage) => {
                let path = stage.directory.join("payload");
                bound.stage = Some(stage);
                bound.expires = Instant::now() + Duration::from_secs(900);
                Some(path)
            }
            Err(_) => {
                let _ = self
                    .bound
                    .take()?
                    .done
                    .send(Err("Cannot prepare a private export".into()));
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
        save: impl FnOnce(&Stage, &str) -> io::Result<String> + Send + 'static,
    ) {
        let Some(bound) = self.bound.take_if(|b| b.url == *url) else {
            return;
        };
        self.publishing = Some(tauri::async_runtime::spawn_blocking(move || {
            let result = if let Some(stage) = bound.stage.filter(|_| success) {
                save(&stage, bound.filename).map_err(|e| format!("Could not save the export: {e}"))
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
#[cfg(not(windows))]
fn publish(stage: &Stage, filename: &str) -> io::Result<String> {
    let file = stage.directory.join("payload");
    let meta = file.symlink_metadata()?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(io::Error::other("empty or invalid export"));
    }
    junban_storage::restrict_private_file(&file)?;
    fs::OpenOptions::new().write(true).open(&file)?.sync_all()?;
    let dir = stage
        .directory
        .parent()
        .expect("private stage in Downloads");
    for name in numbered_names(filename) {
        match junban_storage::publish_private_artifact(&file, &dir.join(&name), false) {
            Ok(()) => return Ok(name),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("too many files with that name"))
}

#[cfg(windows)]
fn publish(stage: &Stage, filename: &str) -> io::Result<String> {
    junban_storage::publish_private_copy(
        &stage.downloads,
        &stage.directory.join("payload"),
        numbered_names(filename),
    )
}

fn numbered_names(filename: &str) -> impl Iterator<Item = String> {
    let (stem, ext) = filename.rsplit_once('.').expect("approved filename");
    (0..10000).map(move |n| {
        if n == 0 {
            filename.into()
        } else {
            format!("{stem} ({n}).{ext}")
        }
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    const ORIGIN: &str = "http://127.0.0.1:4219";
    const NAME: &str = "junban.junban-backup";
    fn url(origin: &str) -> Url {
        Url::parse(&format!("blob:{origin}/{}", uuid::Uuid::new_v4())).unwrap()
    }
    struct Directories {
        downloads: tempfile::TempDir,
        #[cfg(windows)]
        local: tempfile::TempDir,
    }
    impl Directories {
        fn new() -> Self {
            Self {
                downloads: tempfile::tempdir().unwrap(),
                #[cfg(windows)]
                local: tempfile::tempdir().unwrap(),
            }
        }
        fn request(&self, downloads: &mut Downloads, blob: &Url) -> Option<PathBuf> {
            downloads.requested(
                blob,
                self.downloads.path(),
                #[cfg(windows)]
                self.local.path(),
            )
        }
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn shared_downloads_never_stage_webview_bytes_and_publish_only_private_backups() {
        fn acl(path: &Path, script: &str) {
            let result = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", script])
                // Let Windows PowerShell load its inbox ACL module, not pwsh's modules.
                .env_remove("PSModulePath")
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
        let dirs = Directories::new();
        let dir = dirs.downloads.path();
        acl(
            dir,
            r#"$ErrorActionPreference='Stop'; $a=Get-Acl -LiteralPath $env:JUNBAN_TEST_PATH; $sid=[System.Security.Principal.SecurityIdentifier]::new('S-1-1-0'); $a.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')); $a.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'DeleteSubdirectoriesAndFiles','None','None','Allow')); Set-Acl -LiteralPath $env:JUNBAN_TEST_PATH -AclObject $a"#,
        );
        let blob = url(ORIGIN);
        let mut d = Downloads::default();
        d.prepare(NAME).unwrap();
        d.bind(ORIGIN, NAME, blob.clone()).unwrap();
        let path = dirs.request(&mut d, &blob).unwrap();
        assert!(path.starts_with(dirs.local.path()));
        assert_eq!(fs::read_dir(dir).unwrap().count(), 0);
        acl(path.parent().unwrap(), CHECK);
        fs::write(&path, b"private backup").unwrap();
        acl(&path, CHECK);
        d.finished(&blob, true);
        let name = d.receipt(&blob).unwrap().await.unwrap().unwrap();
        assert_eq!(fs::read(dir.join(&name)).unwrap(), b"private backup");
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
        assert_eq!(fs::read_dir(dirs.local.path()).unwrap().count(), 0);
        acl(&dir.join(&name), CHECK);
        acl(
            &dir.join(name),
            r#"$ErrorActionPreference='Stop'; if (!(Get-Acl -LiteralPath $env:JUNBAN_TEST_PATH).AreAccessRulesProtected) {throw 'published ACL is not protected'}"#,
        );
    }
    #[tokio::test]
    async fn complete_backup_is_published_without_replacing_an_existing_file() {
        let dirs = Directories::new();
        let dir = dirs.downloads.path();
        fs::write(dir.join(NAME), b"previous").unwrap();
        let mut d = Downloads::default();
        let blob = url(ORIGIN);
        d.prepare(NAME).unwrap();
        assert!(d.bind(ORIGIN, NAME, url("http://localhost:4219")).is_err());
        d.bind(ORIGIN, NAME, blob.clone()).unwrap();
        assert!(dirs.request(&mut d, &url(ORIGIN)).is_none());
        let stage = dirs.request(&mut d, &blob).unwrap();
        fs::write(&stage, b"complete backup bytes").unwrap();
        d.finished(&blob, true); // WK supplies no final path.
        let name = d.receipt(&blob).unwrap().await.unwrap().unwrap();
        assert_eq!(name, "junban (1).junban-backup");
        assert_eq!(fs::read(dir.join(name)).unwrap(), b"complete backup bytes");
        assert_eq!(fs::read(dir.join(NAME)).unwrap(), b"previous");
        assert!(!stage.exists());
    }
    #[tokio::test]
    async fn outstanding_publication_is_joined_even_if_the_document_navigates() {
        let dirs = Directories::new();
        let mut d = Downloads::default();
        let blob = url(ORIGIN);
        d.prepare(NAME).unwrap();
        d.bind(ORIGIN, NAME, blob.clone()).unwrap();
        let path = dirs.request(&mut d, &blob).unwrap();
        fs::write(path, b"backup").unwrap();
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
        assert!(d.prepare(NAME).is_err());
        let joining = d.drain().unwrap();
        assert!(!joining.inner().is_finished());
        release.send(()).unwrap();
        joining.await.unwrap();
        assert_eq!(receipt.await.unwrap().unwrap(), NAME);
        assert_eq!(
            fs::read(dirs.downloads.path().join(NAME)).unwrap(),
            b"backup"
        );
    }
    #[tokio::test]
    async fn failed_download_removes_partial_file_and_rejects_receipt() {
        let dirs = Directories::new();
        let mut d = Downloads::default();
        let blob = url(ORIGIN);
        assert!(d.prepare("../secrets").is_err());
        d.prepare(NAME).unwrap();
        d.bind(ORIGIN, NAME, blob.clone()).unwrap();
        let path = dirs.request(&mut d, &blob).unwrap();
        fs::write(&path, b"partial").unwrap();
        let receipt = d.receipt(&blob).unwrap();
        d.finished(&blob, false);
        assert!(receipt.await.unwrap().is_err());
        assert!(!path.exists());
        assert_eq!(fs::read_dir(dirs.downloads.path()).unwrap().count(), 0);
    }
    #[tokio::test]
    async fn each_approved_name_is_published_under_exactly_that_name() {
        for name in [
            "junban-tasks.json",
            "junban-tasks.csv",
            "junban-tasks.md",
            "junban.junban-backup",
        ] {
            let dirs = Directories::new();
            let mut d = Downloads::default();
            let blob = url(ORIGIN);
            d.prepare(name).unwrap();
            assert!(d.bind(ORIGIN, "junban-tasks.txt", blob.clone()).is_err());
            d.bind(ORIGIN, name, blob.clone()).unwrap();
            let path = dirs.request(&mut d, &blob).unwrap();
            fs::write(path, name.as_bytes()).unwrap();
            d.finished(&blob, true);
            let published = d.receipt(&blob).unwrap().await.unwrap().unwrap();
            assert_eq!(published, name);
            assert_eq!(
                fs::read(dirs.downloads.path().join(name)).unwrap(),
                name.as_bytes()
            );
            d.drain().unwrap().await.unwrap();
        }
    }
    #[test]
    fn only_the_exact_approved_names_are_admitted() {
        for name in [
            "Junban-Tasks.json",
            "JUNBAN-TASKS.CSV",
            "junban-tasks.MD",
            "Junban.junban-backup",
            " junban-tasks.json",
            "junban-tasks.json ",
            "junban-tasks.markdown",
            "junban-tasks",
            "../junban-tasks.json",
            "nested/junban-tasks.csv",
            "nested\\junban-tasks.csv",
            "/etc/junban-tasks.md",
            "junban-tasks.json/../junban.junban-backup",
            "",
        ] {
            let mut d = Downloads::default();
            assert!(d.prepare(name).is_err(), "{name:?} was admitted");
            assert!(d.prepared.is_none());
        }
    }
}

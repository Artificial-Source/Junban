//! Query or change this installation’s login registration; report effective OS
//! state rather than assuming that writing a preference enabled autostart.

use super::{AppHandle, Desktop, err};
use std::path::PathBuf;

/// The installed executable, captured so login I/O can run on the blocking pool.
pub(super) type Binary = Result<PathBuf, String>;

pub(super) fn binary(desktop: &Desktop) -> Binary {
    desktop.binary.as_ref().cloned().map_err(err)
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(super) use windows::{registration, status};

#[cfg(not(windows))]
pub(super) fn status(
    app: &AppHandle,
    binary: &Binary,
) -> Result<(bool, Option<&'static str>), String> {
    registration(app, binary, None).map(|enabled| (enabled, None))
}

#[cfg(target_os = "macos")]
pub fn registration(app: &AppHandle, _: &Binary, enabled: Option<bool>) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    let os = app.autolaunch();
    if let Some(wanted) = enabled
        && os.is_enabled().map_err(err)? != wanted
    {
        if wanted { os.enable() } else { os.disable() }.map_err(err)?;
    }
    os.is_enabled().map_err(err)
}
#[cfg(target_os = "linux")]
pub fn registration(
    app: &AppHandle,
    binary: &Binary,
    enabled: Option<bool>,
) -> Result<bool, String> {
    use tauri::Manager;
    let file = app
        .path()
        .config_dir()
        .map_err(err)?
        .join("autostart/org.artificialsource.junban.desktop");
    xdg::registration(&file, binary.as_deref().map_err(err)?, enabled)
}
#[cfg(target_os = "linux")]
mod xdg {
    use super::err;
    use std::{fs, io, path::Path};
    use webkit2gtk::glib;
    const GROUP: &str = "Desktop Entry";
    const OWN: &str = "X-Junban-Login";
    fn read(path: &Path) -> Result<Option<glib::KeyFile>, String> {
        let text = match fs::read_to_string(path) {
            Ok(s) => s,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(err(e)),
        };
        let k = glib::KeyFile::new();
        k.load_from_data(&text, glib::KeyFileFlags::NONE)
            .map_err(err)?;
        if k.boolean(GROUP, OWN) != Ok(true) {
            return Err("A different login entry already uses Junban's registration name".into());
        }
        Ok(Some(k))
    }
    fn enabled(k: &glib::KeyFile, binary: &str) -> Result<bool, String> {
        for (key, disabled) in [("Hidden", true), ("X-GNOME-Autostart-enabled", false)] {
            if k.has_key(GROUP, key).map_err(err)?
                && k.boolean(GROUP, key).map_err(err)? == disabled
            {
                return Ok(false);
            }
        }
        if k.string(GROUP, "Type").map_err(err)?.as_str() != "Application" {
            return Ok(false);
        }
        let args =
            glib::shell_parse_argv(k.string(GROUP, "Exec").map_err(err)?.as_str()).map_err(err)?;
        Ok(args.len() == 3
            && args[0] == "/usr/bin/env"
            && args[1] == std::ffi::OsStr::new(&binary.replace('%', "%%"))
            && args[2] == "--hidden")
    }
    pub(super) fn registration(
        path: &Path,
        binary: &Path,
        wanted: Option<bool>,
    ) -> Result<bool, String> {
        let binary = binary
            .to_str()
            .ok_or("Login registration requires a UTF-8 installation path")?;
        let old = read(path)?;
        let current = old
            .as_ref()
            .map(|k| enabled(k, binary))
            .transpose()?
            .unwrap_or(false);
        if let Some(wanted) = wanted
            && wanted != current
        {
            if wanted {
                // Desktop Entry's Exec field is not a shell command. Quote the
                // full path, escape reserved characters, and double literal %.
                // GLib checks argv[0] for existence *before* expanding %%.
                // A fixed executable keeps installations with literal '%' valid.
                let mut exec = String::from("/usr/bin/env \"");
                for c in binary.chars() {
                    if matches!(c, '\"' | '\\' | '$' | '`') {
                        exec.push('\\');
                    }
                    if c == '%' {
                        exec.push('%');
                    }
                    exec.push(c);
                }
                exec.push_str("\" --hidden");
                let k = glib::KeyFile::new();
                k.set_string(GROUP, "Type", "Application");
                k.set_string(GROUP, "Name", "Junban");
                k.set_string(GROUP, "Exec", &exec);
                k.set_boolean(GROUP, "Terminal", false);
                k.set_boolean(GROUP, OWN, true);
                fs::create_dir_all(path.parent().expect("autostart directory")).map_err(err)?;
                junban_storage::atomic_publish_private_bytes(
                    path,
                    k.to_data().as_bytes(),
                    old.is_some(),
                )
                .map_err(err)?;
            } else {
                junban_storage::remove_private_file_durable(path).map_err(err)?;
            }
            return read(path)?
                .as_ref()
                .map(|k| enabled(k, binary))
                .transpose()
                .map(|v| v.unwrap_or(false));
        }
        Ok(current)
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn exact_hidden_command_roundtrips_and_disabled_registration_is_off() {
            let d = tempfile::tempdir().unwrap();
            let file = d.path().join("autostart/Junban.desktop");
            let bin = Path::new("/tmp/Jun ban 25%/$app");
            assert!(registration(&file, bin, Some(true)).unwrap());
            let k = read(&file).unwrap().unwrap();
            k.set_boolean(GROUP, "Hidden", true);
            fs::write(&file, k.to_data().as_bytes()).unwrap();
            assert!(!registration(&file, bin, None).unwrap());
            assert!(registration(&file, bin, Some(true)).unwrap());
            assert!(!registration(&file, bin, Some(false)).unwrap());
            fs::write(&file, "[Desktop Entry]\nType=Application\nName=Other\n").unwrap();
            assert!(registration(&file, bin, Some(true)).is_err());
            assert!(fs::read_to_string(file).unwrap().contains("Name=Other"));
        }
    }
}

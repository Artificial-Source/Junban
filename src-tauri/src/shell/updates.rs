//! Validate update configuration, offers and downloaded artifacts before
//! letting installation interrupt the running owner.

use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Url};
use tauri_plugin_updater::{Config, Update, UpdaterExt};

#[derive(Serialize)]
pub(super) struct Offer {
    version: String,
    notes: Option<String>,
}
fn loopback(url: &Url) -> bool {
    url.host_str()
        .and_then(|h| h.trim_matches(['[', ']']).parse::<std::net::IpAddr>().ok())
        .is_some_and(|ip| ip.is_loopback())
}
fn allowed(url: &Url, insecure: bool) -> bool {
    url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && if insecure {
            url.scheme() == "http" && loopback(url)
        } else {
            url.scheme() == "https"
        }
}
pub(super) fn configuration(raw: Option<&serde_json::Value>) -> Option<Config> {
    let c: Config = serde_json::from_value(raw?.clone()).ok()?;
    (!c.pubkey.trim().is_empty()
        && c.require_signed_version
        && !c.allow_downgrades
        && !c.dangerous_accept_invalid_certs
        && !c.dangerous_accept_invalid_hostnames
        && !c.endpoints.is_empty()
        && c.endpoints
            .iter()
            .all(|u| allowed(u, c.dangerous_insecure_transport_protocol))
        && c.windows
            .as_ref()
            .is_none_or(|w| w.install_mode.to_string() == "passive" && w.installer_args.is_empty()))
    .then_some(c)
}
pub(super) async fn check(
    app: &AppHandle,
    offer: &mut Option<Update>,
) -> Result<Option<Offer>, String> {
    *offer = None;
    let config =
        configuration(app.config().plugins.0.get("updater")).ok_or("Updates are unconfigured")?;
    let builder = app
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .configure_client(|c| c.redirect(reqwest::redirect::Policy::none()));
    #[cfg(windows)]
    let builder = builder
        .clear_installer_args()
        .restart_after_install(false)
        .installer_args(["/R", "/ARGS"])
        .on_before_exit(|| {
            // Our joined handoff has already released the profile and singleton.
            // Default Tauri cleanup would also destroy the error UI if ShellExecute fails.
        });
    let Some(mut update) = builder
        .build()
        .map_err(|_| "Cannot configure the update check")?
        .check()
        .await
        .map_err(|_| "Could not check the update feed. Try again later.")?
    else {
        return Ok(None);
    };
    let url = &update.download_url;
    if !allowed(url, config.dangerous_insecure_transport_protocol)
        || (config.dangerous_insecure_transport_protocol
            && !config.endpoints.iter().any(|e| e.origin() == url.origin()))
    {
        return Err("The update feed offered an untrusted download location".into());
    }
    update.timeout = Some(Duration::from_secs(180));
    let result = Offer {
        version: update.version.clone(),
        notes: update.body.clone(),
    };
    *offer = Some(update);
    Ok(Some(result))
}
pub(super) async fn verified(offer: &Update) -> Result<Vec<u8>, String> {
    let bytes = offer.download(|_, _| {}, || {}).await.map_err(|_| {
        "Download or signature verification failed. Your current workspace is unchanged."
            .to_string()
    })?;
    #[cfg(target_os = "linux")]
    {
        let version = offer.version.clone();
        tokio::task::spawn_blocking(move || {
            verify_deb(&bytes, &version)
                .map(|()| bytes)
                .map_err(|e| format!("Not a compatible Junban update: {e}"))
        })
        .await
        .map_err(|_| "Package validation stopped".to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    Ok(bytes)
}
#[cfg(target_os = "linux")]
fn verify_deb(bytes: &[u8], version: &str) -> std::io::Result<()> {
    use std::{
        io::{self, Write},
        process::Command,
    };
    let mut file = tempfile::NamedTempFile::new()?;
    file.write_all(bytes)?;
    let output = Command::new("/usr/bin/dpkg-deb")
        .arg("--field")
        .arg(file.path())
        .args(["Package", "Version", "Architecture"])
        .env("LC_ALL", "C")
        .output()?;
    if !output.status.success()
        || !matching_control(&String::from_utf8_lossy(&output.stdout), version)
    {
        return Err(io::Error::other(
            "package name, version or architecture differs from this installation",
        ));
    }
    Ok(())
}
#[cfg(target_os = "linux")]
fn matching_control(fields: &str, version: &str) -> bool {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        _ => return false,
    };
    let field = |key: &str| fields.lines().find_map(|line| line.strip_prefix(key));
    field("Package: ") == Some("junban")
        && field("Version: ") == Some(version)
        && field("Architecture: ") == Some(arch)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unsigned_downgrade_and_nonloopback_test_feeds_are_not_configured() {
        assert!(configuration(None).is_none());
        let mut c = serde_json::json!({"pubkey":"throwaway-test-marker", "requireSignedVersion":true,"dangerousInsecureTransportProtocol":true,"endpoints":["http://127.0.0.1:9123/feed"]});
        assert!(configuration(Some(&c)).is_some());
        c["allowDowngrades"] = true.into();
        assert!(configuration(Some(&c)).is_none());
        c["allowDowngrades"] = false.into();
        c["requireSignedVersion"] = false.into();
        assert!(configuration(Some(&c)).is_none());
        c["requireSignedVersion"] = true.into();
        c["endpoints"][0] = "http://outside.example/feed".into();
        assert!(configuration(Some(&c)).is_none());
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[test]
    fn foreign_debian_architecture_or_mislabelled_version_is_refused_before_drain() {
        assert!(matching_control(
            "Package: junban\nVersion: 2.0.0\nArchitecture: amd64",
            "2.0.0"
        ));
        assert!(!matching_control(
            "Package: junban\nVersion: 2.0.0\nArchitecture: arm64",
            "2.0.0"
        ));
        assert!(!matching_control(
            "Package: junban\nVersion: 1.0.0\nArchitecture: amd64",
            "2.0.0"
        ));
    }
}

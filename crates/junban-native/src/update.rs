//! Signed self-update for packaged builds.
//!
//! Packaging fixes the feed address and the minisign public key when the binary is built;
//! a build without them has no updater. A release is installed only after its bytes verify
//! against that key and its signature names the offered version.

use std::{convert::Infallible, ffi::OsString, net::IpAddr, time::Duration};

use base64::{Engine, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
use reqwest::{Client, StatusCode, Url, header::ACCEPT, redirect::Policy};
use semver::Version;
use serde::Deserialize;

/// Packaging may stamp the release version without editing the workspace manifest.
pub const VERSION: &str = match option_env!("JUNBAN_NATIVE_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};
const ENDPOINT: Option<&str> = option_env!("JUNBAN_UPDATE_ENDPOINT");
const PUBLIC_KEY: Option<&str> = option_env!("JUNBAN_UPDATE_PUBLIC_KEY");
const UNCHANGED: &str =
    "Download or signature verification failed. Your current workspace is unchanged.";

#[derive(Deserialize)]
struct Offer {
    version: Version,
    url: String,
    signature: String,
}

/// Installs a newer signed release and reopens Junban with `arguments`.
///
/// Returns only when the feed offers nothing newer than this build.
pub async fn install_newer(arguments: Vec<OsString>) -> Result<(), String> {
    let (endpoint, key) = configuration().ok_or("Updates are unconfigured")?;
    let client = Client::builder()
        .redirect(Policy::none())
        .build()
        .map_err(|_| "Cannot configure the update check")?;
    let Some(offer) = offered(&client, &endpoint).await? else {
        return Ok(());
    };
    let response = client
        .get(&offer.url)
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .map_err(|_| UNCHANGED)?;
    if response.status() != StatusCode::OK {
        return Err(UNCHANGED.into());
    }
    let package = response.bytes().await.map_err(|_| UNCHANGED)?;
    if !signed(&key, &package, &offer.signature, &offer.version) {
        return Err(UNCHANGED.into());
    }
    match install(&offer.version, &package, arguments)? {}
}

fn configuration() -> Option<(Url, PublicKey)> {
    let endpoint = Url::parse(ENDPOINT?).ok().filter(trusted_location)?;
    let key = PublicKey::decode(&text(PUBLIC_KEY?)?).ok()?;
    Some((endpoint, key))
}

/// Keys and signatures travel as base64 of minisign's text files.
fn text(encoded: &str) -> Option<String> {
    String::from_utf8(STANDARD.decode(encoded.trim()).ok()?).ok()
}

/// Release feeds are HTTPS. Plain HTTP is accepted from this machine only, for package tests.
fn trusted_location(url: &Url) -> bool {
    let local = || {
        url.host_str()
            .and_then(|host| host.trim_matches(['[', ']']).parse::<IpAddr>().ok())
            .is_some_and(|address| address.is_loopback())
    };
    url.username().is_empty()
        && url.password().is_none()
        && match url.scheme() {
            "https" => url.host().is_some(),
            "http" => local(),
            _ => false,
        }
}

async fn offered(client: &Client, endpoint: &Url) -> Result<Option<Offer>, String> {
    let unavailable = "Could not check the update feed. Try again later.";
    let response = client
        .get(endpoint.clone())
        .header(ACCEPT, "application/json")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| unavailable)?;
    match response.status() {
        StatusCode::NO_CONTENT => return Ok(None),
        StatusCode::OK => {}
        _ => return Err(unavailable.into()),
    }
    let offer: Offer = response.json().await.map_err(|_| unavailable)?;
    let current = Version::parse(VERSION).map_err(|_| "This build has no valid version")?;
    if offer.version <= current {
        return Ok(None);
    }
    // A local test feed may only serve its own artifacts.
    let trusted = Url::parse(&offer.url).is_ok_and(|url| {
        trusted_location(&url) && (endpoint.scheme() != "http" || url.origin() == endpoint.origin())
    });
    if !trusted {
        return Err("The update feed offered an untrusted download location".into());
    }
    Ok(Some(offer))
}

fn signed(key: &PublicKey, package: &[u8], signature: &str, version: &Version) -> bool {
    let Some(signature) = text(signature).and_then(|text| Signature::decode(&text).ok()) else {
        return false;
    };
    // The signer names the release it approved, so a signed package cannot be offered as another version.
    let approved = format!("version:{version}");
    key.verify(package, &signature, false).is_ok()
        && signature
            .trusted_comment()
            .split('\t')
            .any(|field| field == approved)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn install(
    version: &Version,
    package: &[u8],
    arguments: Vec<OsString>,
) -> Result<Infallible, String> {
    use std::{
        io::Write,
        os::unix::process::CommandExt,
        process::{Command, Stdio},
    };
    let failed = |error: std::io::Error| format!("Installation failed: {error}");
    // dpkg replaces the file behind this path, so resolve it before installing.
    let executable = std::env::current_exe().map_err(failed)?;
    let mut deb = tempfile::Builder::new()
        .suffix(".deb")
        .tempfile()
        .map_err(failed)?;
    deb.write_all(package).map_err(failed)?;
    let control = Command::new("/usr/bin/dpkg-deb")
        .arg("--field")
        .arg(deb.path())
        .args(["Package", "Version", "Architecture"])
        .env("LC_ALL", "C")
        .output()
        .map_err(failed)?;
    if !control.status.success()
        || !matching_control(&String::from_utf8_lossy(&control.stdout), version)
    {
        return Err("Not a compatible Junban update: package name, version or architecture differs from this installation".into());
    }
    // A desktop session answers through polkit; an unattended host needs passwordless sudo.
    let installed = [&["pkexec"][..], &["sudo", "-n"]].iter().any(|elevate| {
        Command::new(elevate[0])
            .args(&elevate[1..])
            .args(["/usr/bin/dpkg", "--install"])
            .arg(deb.path())
            .stdin(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    });
    if !installed {
        return Err(
            "Installation failed: administrator approval was not given. Your current workspace is unchanged."
                .into(),
        );
    }
    drop(deb);
    Err(format!(
        "Could not open installed Junban: {}",
        Command::new(executable).args(arguments).exec()
    ))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn matching_control(fields: &str, version: &Version) -> bool {
    let architecture = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        _ => return false,
    };
    let field = |key: &str| fields.lines().find_map(|line| line.strip_prefix(key));
    field("Package: ") == Some("junban-native")
        && field("Version: ") == Some(version.to_string().as_str())
        && field("Architecture: ") == Some(architecture)
}

#[cfg(target_os = "macos")]
fn install(_: &Version, package: &[u8], arguments: Vec<OsString>) -> Result<Infallible, String> {
    use std::{
        fs,
        io::Write,
        process::{Command, Stdio},
    };
    let failed = |error: std::io::Error| format!("Installation failed: {error}");
    let outside = "Junban can only update itself when opened from its application bundle";
    let executable = std::env::current_exe().map_err(failed)?;
    // <Name>.app/Contents/MacOS/<executable>
    let bundle = executable
        .ancestors()
        .nth(3)
        .filter(|path| path.extension().is_some_and(|extension| extension == "app"))
        .ok_or(outside)?;
    let (Some(folder), Some(name)) = (bundle.parent(), bundle.file_name()) else {
        return Err(outside.into());
    };
    let inside = executable.strip_prefix(bundle).map_err(|_| outside)?;
    // Staging beside the bundle keeps both renames on one volume.
    let staging = tempfile::Builder::new()
        .prefix(".junban-update-")
        .tempdir_in(folder)
        .map_err(failed)?;
    let mut tar = Command::new("/usr/bin/tar")
        .args(["-xzf", "-", "-C"])
        .arg(staging.path())
        .stdin(Stdio::piped())
        .spawn()
        .map_err(failed)?;
    let written = tar
        .stdin
        .take()
        .map(|mut input| input.write_all(package))
        .unwrap_or(Ok(()));
    let extracted = tar.wait().map_err(failed)?;
    let fresh = staging.path().join(name);
    if written.is_err() || !extracted.success() || !fresh.join(inside).is_file() {
        return Err("Not a compatible Junban update: the archive is not this application".into());
    }
    let previous = staging.path().join("previous");
    fs::rename(bundle, &previous).map_err(failed)?;
    if let Err(error) = fs::rename(&fresh, bundle) {
        fs::rename(&previous, bundle).map_err(failed)?;
        return Err(failed(error));
    }
    drop(staging);
    Command::new(&executable)
        .args(arguments)
        .spawn()
        .map_err(|error| format!("Could not open installed Junban: {error}"))?;
    std::process::exit(0)
}

#[cfg(windows)]
fn install(version: &Version, package: &[u8], _: Vec<OsString>) -> Result<Infallible, String> {
    use std::{fs, process::Command};
    let failed = |error: std::io::Error| format!("Installation failed: {error}");
    // The installer replaces this executable, so it has to outlive this process.
    let installer = std::env::temp_dir().join(format!("junban-native-{version}-setup.exe"));
    fs::write(&installer, package).map_err(failed)?;
    // Passive mode shows progress only; /R reopens Junban once the files are in place.
    Command::new(&installer)
        .args(["/P", "/R"])
        .spawn()
        .map_err(failed)?;
    std::process::exit(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PACKAGE: &[u8] = b"Junban update fixture\n";

    // Throwaway keys in the encoding packaging uses: base64 of minisign's text files.
    fn sign(key: &minisign::KeyPair, approved: &str) -> String {
        let signature = minisign::sign(None, &key.sk, PACKAGE, Some(approved), None).unwrap();
        STANDARD.encode(signature.to_string())
    }

    fn public(key: &minisign::KeyPair) -> PublicKey {
        PublicKey::decode(&text(&STANDARD.encode(key.pk.to_box().unwrap().to_string())).unwrap())
            .unwrap()
    }

    #[test]
    fn only_the_signed_bytes_and_version_are_accepted() {
        let key = minisign::KeyPair::generate_unencrypted_keypair().unwrap();
        let other = minisign::KeyPair::generate_unencrypted_keypair().unwrap();
        let version = Version::new(2, 0, 0);
        let signature = sign(&key, "file:junban.deb\tversion:2.0.0");
        assert!(signed(&public(&key), PACKAGE, &signature, &version));
        assert!(!signed(
            &public(&key),
            b"Junban update fixturE\n",
            &signature,
            &version
        ));
        assert!(!signed(
            &public(&key),
            PACKAGE,
            &signature,
            &Version::new(2, 0, 1)
        ));
        assert!(!signed(&public(&other), PACKAGE, &signature, &version));
        assert!(!signed(&public(&key), PACKAGE, "", &version));
        // A signature that does not name exactly this version approves nothing.
        for approved in ["timestamp:1", "version:2.0.0-beta.1", "file:version:2.0.0"] {
            assert!(!signed(
                &public(&key),
                PACKAGE,
                &sign(&key, approved),
                &version
            ));
        }
    }

    #[test]
    fn feeds_are_https_or_this_machine() {
        let trusted = |url: &str| trusted_location(&Url::parse(url).unwrap());
        assert!(trusted("https://updates.example/junban"));
        assert!(trusted("http://127.0.0.1:9123/update"));
        assert!(trusted("http://[::1]:9123/update"));
        assert!(!trusted("http://updates.example/junban"));
        assert!(!trusted("http://localhost:9123/update"));
        assert!(!trusted("https://user:secret@updates.example/junban"));
        assert!(!trusted("file:///tmp/update"));
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[test]
    fn another_package_architecture_or_version_is_refused() {
        let version = Version::new(2, 0, 0);
        let control = |package, version, architecture| {
            format!("Package: {package}\nVersion: {version}\nArchitecture: {architecture}\n")
        };
        assert!(matching_control(
            &control("junban-native", "2.0.0", "amd64"),
            &version
        ));
        assert!(!matching_control(
            &control("junban", "2.0.0", "amd64"),
            &version
        ));
        assert!(!matching_control(
            &control("junban-native", "2.0.1", "amd64"),
            &version
        ));
        assert!(!matching_control(
            &control("junban-native", "2.0.0", "arm64"),
            &version
        ));
    }
}

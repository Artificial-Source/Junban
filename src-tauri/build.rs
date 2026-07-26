use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::env;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const DESKTOP_ARTIFACT: &str = "resources/desktop-server/artifact";
const DESKTOP_MANIFEST: &str = "resources/desktop-server/artifact/manifest.json";
const DESKTOP_PROTOCOL: u64 = 2;
const NODE_MODULE_ABI: &str = "127";

const APP_COMMANDS: &[&str] = &[
    "complete_shutdown",
    "cancel_shutdown",
    "renderer_ready_for_shutdown",
    "native_notification_status",
    "native_request_notification_permission",
    "deliver_native_reminder",
    "durable_ensure_database_directory",
    "durable_write_database_temp",
    "durable_write_save_marker_temp",
    "durable_write_migration_backup_temp",
    "durable_rename_database_artifact",
    "durable_remove_database_artifact",
    "desktop_runtime_config",
    "desktop_runtime_connection_config",
    "desktop_runtime_retry",
    "desktop_runtime_set_port",
    "desktop_runtime_set_hosted_access",
    "desktop_runtime_rotate_token",
    "desktop_restore_pre_cutover_backup",
    "desktop_runtime_request_restart",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    version: u64,
    target: String,
    node: RuntimeAbi,
    addon: AddonAbi,
    app_version: String,
    protocol: u64,
    files: Vec<ManifestFile>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeAbi {
    version: String,
    module_abi: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddonAbi {
    module_abi: String,
}

#[derive(Deserialize)]
struct ManifestFile {
    path: String,
    sha256: String,
    size: u64,
}

fn sha256(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn plain_relative(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value);
    if path.as_os_str().is_empty()
        || path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("desktop artifact manifest contains an unsafe path".into());
    }
    Ok(path.to_path_buf())
}

fn collect_files(root: &Path, current: &Path, result: &mut BTreeSet<String>) -> Result<(), String> {
    for entry in fs::read_dir(current).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
        if metadata.file_type().is_symlink() {
            return Err("desktop artifact contains a symlink".into());
        }
        if metadata.is_dir() {
            collect_files(root, &path, result)?;
        } else if metadata.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|error| error.to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            if relative != "manifest.json" {
                result.insert(relative);
            }
        } else {
            return Err("desktop artifact contains an unexpected entry type".into());
        }
    }
    Ok(())
}

fn verify_desktop_artifact() -> Result<(), String> {
    let target = env::var("TARGET").map_err(|_| "Rust TARGET is unavailable")?;
    let app_version = env::var("CARGO_PKG_VERSION").map_err(|_| "app version is unavailable")?;
    let root = Path::new(DESKTOP_ARTIFACT);
    let manifest_path = Path::new(DESKTOP_MANIFEST);
    let metadata = fs::symlink_metadata(manifest_path).map_err(|error| {
        format!("packaged desktop-server artifact is missing; run the Tauri build hook: {error}")
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("packaged desktop-server manifest is not a plain file".into());
    }
    let bytes = fs::read(manifest_path).map_err(|error| error.to_string())?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("packaged desktop-server manifest is oversized".into());
    }
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if manifest.format != "junban-desktop-server-artifact"
        || manifest.version != 1
        || manifest.target != target
        || manifest.app_version != app_version
        || manifest.protocol != DESKTOP_PROTOCOL
        || manifest.addon.module_abi != manifest.node.module_abi
        || manifest.node.module_abi != NODE_MODULE_ABI
        || !manifest.node.version.starts_with("22.")
    {
        return Err("packaged desktop-server compatibility metadata is stale or mismatched".into());
    }

    let mut listed = BTreeSet::new();
    for entry in &manifest.files {
        let relative = plain_relative(&entry.path)?;
        if !listed.insert(entry.path.clone()) {
            return Err("packaged desktop-server manifest contains duplicate files".into());
        }
        let absolute = root.join(relative);
        let metadata = fs::symlink_metadata(&absolute).map_err(|error| error.to_string())?;
        if metadata.file_type().is_symlink() || !metadata.is_file() || metadata.len() != entry.size
        {
            return Err(format!(
                "packaged desktop-server file metadata mismatch: {}",
                entry.path
            ));
        }
        if entry.sha256.len() != 64 || sha256(&absolute)? != entry.sha256 {
            return Err(format!(
                "packaged desktop-server checksum mismatch: {}",
                entry.path
            ));
        }
    }
    let mut actual = BTreeSet::new();
    collect_files(root, root, &mut actual)?;
    if actual != listed {
        return Err("packaged desktop-server artifact contains missing or unexpected files".into());
    }
    Ok(())
}

fn main() {
    println!("cargo:rerun-if-changed={DESKTOP_MANIFEST}");
    println!("cargo:rerun-if-env-changed=PROFILE");
    if env::var("PROFILE").as_deref() == Ok("release") {
        verify_desktop_artifact().unwrap_or_else(|error| panic!("{error}"));
    }

    let attributes = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS));

    #[cfg(target_os = "windows")]
    let attributes = {
        let manifest_path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("windows-app-manifest.xml")
            .canonicalize()
            .expect("failed to resolve Windows app manifest path");
        println!("cargo:rerun-if-changed={}", manifest_path.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
        println!(
            "cargo:rustc-link-arg=/MANIFESTINPUT:{}",
            manifest_path.display()
        );
        attributes.windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest())
    };

    tauri_build::try_build(attributes).expect("failed to build Tauri command permissions");
}

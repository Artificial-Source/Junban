//! Throwaway update signer for package tests. It never sees a release key.
//!
//! `sign-update generate <secret-key>` writes a new unencrypted key, readable by its owner
//! only, and prints the public key in the form packaging compiles into the app.
//! `sign-update sign <secret-key> <version> <file>` writes `<file>.sig`, approving `<file>`
//! as that version.

use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::Path,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use minisign::{KeyPair, SecretKey, SecretKeyBox};

type Result<T = ()> = std::result::Result<T, Box<dyn std::error::Error>>;

fn main() -> Result {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    match arguments.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["generate", key] => generate(Path::new(key)),
        ["sign", key, version, file] => sign(Path::new(key), version, Path::new(file)),
        _ => Err(
            "usage: sign-update generate <secret-key> | sign <secret-key> <version> <file>".into(),
        ),
    }
}

fn generate(path: &Path) -> Result {
    let KeyPair { pk, sk } = KeyPair::generate_unencrypted_keypair()?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(
        sk.to_box(Some("throwaway package-test key"))?
            .to_string()
            .as_bytes(),
    )?;
    println!("{}", STANDARD.encode(pk.to_box()?.to_string()));
    Ok(())
}

fn sign(key: &Path, version: &str, file: &Path) -> Result {
    let key =
        SecretKey::from_unencrypted_box(SecretKeyBox::from_string(&fs::read_to_string(key)?)?)?;
    let name = file.file_name().ok_or("no file name")?.to_string_lossy();
    let approved = format!("file:{name}\tversion:{version}");
    let signature = minisign::sign(None, &key, File::open(file)?, Some(&approved), None)?;
    let mut target = file.as_os_str().to_owned();
    target.push(".sig");
    fs::write(target, STANDARD.encode(signature.to_string()))?;
    Ok(())
}

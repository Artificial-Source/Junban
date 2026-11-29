use super::{AppHandle, Desktop, err};
use std::{ffi::OsString, io, path::Path};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE},
    types::ToRegValue,
};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

pub(in crate::shell) fn registration(
    _: &AppHandle,
    desktop: &Desktop,
    wanted: Option<bool>,
) -> Result<bool, String> {
    // The per-user installer and the GUI always use HKCU, even when elevated.
    apply(
        &RegKey::predef(HKEY_CURRENT_USER),
        RUN,
        desktop.binary.as_ref().map_err(err)?,
        wanted,
    )
    .map_err(err)
}

fn apply(user: &RegKey, run: &str, binary: &Path, wanted: Option<bool>) -> io::Result<bool> {
    let mut command = OsString::from("\"");
    command.push(binary);
    command.push("\" --hidden");
    let expected = command.to_reg_value();
    let key = if wanted == Some(true) {
        user.create_subkey_with_flags(run, KEY_QUERY_VALUE | KEY_SET_VALUE)?
            .0
    } else {
        let access = if wanted.is_some() {
            KEY_QUERY_VALUE | KEY_SET_VALUE
        } else {
            KEY_QUERY_VALUE
        };
        match user.open_subkey_with_flags(run, access) {
            Ok(key) => key,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(e),
        }
    };
    let read = || match key.get_raw_value("Junban") {
        Ok(value) => Ok(value == expected),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    };
    let current = read()?;
    match wanted {
        Some(true) if !current => key.set_raw_value("Junban", &expected)?,
        Some(false) if current => key.delete_value("Junban")?,
        _ => return Ok(current),
    }
    read()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hkcu_quoted_hidden_command_is_read_back_and_foreign_value_is_not_removed() {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let path = format!(r"Software\Junban-test-{}", uuid::Uuid::new_v4());
        let binary = Path::new(r"C:\A B\100%\Junban.exe");
        assert!(!apply(&user, &path, binary, None).unwrap());
        assert!(apply(&user, &path, binary, Some(true)).unwrap());
        let key = user
            .open_subkey_with_flags(&path, KEY_QUERY_VALUE | KEY_SET_VALUE)
            .unwrap();
        assert_eq!(
            key.get_value::<String, _>("Junban").unwrap(),
            r#""C:\A B\100%\Junban.exe" --hidden"#
        );
        key.set_value("Junban", &"foreign").unwrap();
        assert!(!apply(&user, &path, binary, Some(false)).unwrap());
        assert_eq!(key.get_value::<String, _>("Junban").unwrap(), "foreign");
        assert!(apply(&user, &path, binary, Some(true)).unwrap());
        assert!(!apply(&user, &path, binary, Some(false)).unwrap());
        drop(key);
        user.delete_subkey(&path).unwrap();
    }
}

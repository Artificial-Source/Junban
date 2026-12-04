//! Match the per-user Run entry to this executable and respect Windows startup
//! approval; leave registrations belonging to another installation alone.

use super::{AppHandle, Desktop, err};
use std::{ffi::OsString, io, path::Path};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE},
    types::ToRegValue,
};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const DISABLED: &str = "Windows disabled Junban at login. To re-enable it, open Settings > Apps > Startup and turn on Junban.";

pub(in crate::shell) fn status(
    _: &AppHandle,
    desktop: &Desktop,
) -> Result<(bool, Option<&'static str>), String> {
    inspect(
        &RegKey::predef(HKEY_CURRENT_USER),
        RUN,
        APPROVED,
        desktop.binary.as_ref().map_err(err)?,
        None,
    )
    .map_err(err)
}

pub(in crate::shell) fn registration(
    _: &AppHandle,
    desktop: &Desktop,
    wanted: Option<bool>,
) -> Result<bool, String> {
    // The per-user installer and the GUI always use HKCU, even when elevated.
    let (enabled, reason) = inspect(
        &RegKey::predef(HKEY_CURRENT_USER),
        RUN,
        APPROVED,
        desktop.binary.as_ref().map_err(err)?,
        wanted,
    )
    .map_err(err)?;
    if wanted == Some(true)
        && let Some(reason) = reason
    {
        return Err(reason.into());
    }
    Ok(enabled)
}

fn inspect(
    user: &RegKey,
    run: &str,
    approved: &str,
    binary: &Path,
    wanted: Option<bool>,
) -> io::Result<(bool, Option<&'static str>)> {
    // Approval applies only if the Run command still launches this installation.
    if !apply(user, run, binary, wanted)? {
        return Ok((false, None));
    }
    let value = match user
        .open_subkey_with_flags(approved, KEY_QUERY_VALUE)
        .and_then(|key| key.get_raw_value("Junban"))
    {
        Ok(value) => value,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok((true, None)),
        Err(e) => return Err(e),
    };
    if value.vtype == winreg::enums::REG_BINARY && value.bytes.len() == 12 {
        match &value.bytes[..4] {
            [2 | 6, 0, 0, 0] => return Ok((true, None)),
            [3 | 7, 0, 0, 0] => return Ok((false, Some(DISABLED))),
            _ => (),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "Unknown Windows startup approval. Check Junban in Settings > Apps > Startup.",
    ))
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
    fn windows_disabling_the_exact_registration_is_effective_until_reenabled_in_settings() {
        use winreg::{RegValue, enums::REG_BINARY};
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let root = format!(r"Software\Junban-test-{}", uuid::Uuid::new_v4());
        let run = format!(r"{root}\Run");
        let policy = format!(r"{root}\Approved");
        let binary = Path::new(r"C:\Junban\Junban.exe");
        let get = |wanted| inspect(&user, &run, &policy, binary, wanted);
        assert_eq!(get(Some(true)).unwrap(), (true, None));
        let key = user.create_subkey(&policy).unwrap().0;
        let set = |tag| {
            let mut data = [0; 12];
            data[0] = tag;
            key.set_raw_value(
                "Junban",
                &RegValue {
                    vtype: REG_BINARY,
                    bytes: (&data[..]).into(),
                },
            )
            .unwrap();
        };
        set(3);
        assert_eq!(get(None).unwrap(), (false, Some(DISABLED)));
        assert_eq!(get(Some(true)).unwrap(), (false, Some(DISABLED)));
        set(2);
        assert_eq!(get(None).unwrap(), (true, None));
        set(0xff);
        assert_eq!(get(None).unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert_eq!(get(Some(false)).unwrap(), (false, None));
        drop(key);
        user.delete_subkey_all(&root).unwrap();
    }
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

//! Read-only inspection of the opened filesystem object. This is a writer
//! allowlist, not an effective-access simulation for any particular token.
#![allow(unsafe_code)] // Win32 token, volume and security descriptor APIs have no std equivalent.

use std::{
    fs,
    mem::{offset_of, size_of, size_of_val},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr,
};

use windows_sys::Win32::{
    Foundation::{ERROR_SUCCESS, GENERIC_EXECUTE, GENERIC_READ, LocalFree},
    Security::{
        ACCESS_ALLOWED_ACE, ACE_HEADER,
        Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
        CONTAINER_INHERIT_ACE, CopySid, DACL_SECURITY_INFORMATION, EqualSid, GetAce,
        GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, GetTokenInformation,
        INHERIT_ONLY_ACE, INHERITED_ACE, IsValidAcl, IsValidSecurityDescriptor, IsValidSid,
        IsWellKnownSid, NO_PROPAGATE_INHERIT_ACE, OBJECT_INHERIT_ACE, OWNER_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, PSID, SE_SID, SECURITY_NT_AUTHORITY, SID, SID_IDENTIFIER_AUTHORITY,
        TOKEN_QUERY, TokenUser, WinBuiltinAdministratorsSid, WinLocalSystemSid,
    },
    Storage::FileSystem::{
        FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_EXECUTE,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_EXECUTE,
        FILE_GENERIC_READ, FILE_READ_ATTRIBUTES, GetFinalPathNameByHandleW,
        GetVolumeInformationByHandleW, READ_CONTROL, VOLUME_NAME_GUID,
    },
    System::{
        SystemServices::{
            ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE, FILE_PERSISTENT_ACLS, SE_TOKEN_USER,
            SECURITY_SERVICE_ID_BASE_RID, SECURITY_TRUSTED_INSTALLER_RID1,
            SECURITY_TRUSTED_INSTALLER_RID2, SECURITY_TRUSTED_INSTALLER_RID3,
            SECURITY_TRUSTED_INSTALLER_RID4, SECURITY_TRUSTED_INSTALLER_RID5, SID_REVISION,
        },
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
};

pub(super) fn loader_error(code: i32) -> bool {
    use windows_sys::Win32::Foundation::{
        ERROR_ACCESS_DISABLED_BY_POLICY, ERROR_BAD_EXE_FORMAT, ERROR_BAD_FORMAT,
        ERROR_BAD_PATHNAME, ERROR_DLL_NOT_FOUND, ERROR_ELEVATION_REQUIRED,
        ERROR_EXE_MACHINE_TYPE_MISMATCH, ERROR_EXE_MARKED_INVALID, ERROR_FILE_CORRUPT,
        ERROR_INVALID_EXE_SIGNATURE, ERROR_INVALID_IMAGE_HASH, ERROR_MOD_NOT_FOUND,
        ERROR_SXS_CANT_GEN_ACTCTX,
    };
    matches!(
        code as u32,
        ERROR_ACCESS_DISABLED_BY_POLICY
            | ERROR_BAD_EXE_FORMAT
            | ERROR_BAD_FORMAT
            | ERROR_BAD_PATHNAME
            | ERROR_DLL_NOT_FOUND
            | ERROR_ELEVATION_REQUIRED
            | ERROR_EXE_MACHINE_TYPE_MISMATCH
            | ERROR_EXE_MARKED_INVALID
            | ERROR_FILE_CORRUPT
            | ERROR_INVALID_EXE_SIGNATURE
            | ERROR_INVALID_IMAGE_HASH
            | ERROR_MOD_NOT_FOUND
            | ERROR_SXS_CANT_GEN_ACTCTX
    )
}

use super::Entry;

// SID is a variable-length structure; the SDK's SID type has room for just
// its first sub-authority. This one has the six RIDs of NT SERVICE\TrustedInstaller.
#[repr(C)]
struct ServiceSid {
    revision: u8,
    count: u8,
    authority: SID_IDENTIFIER_AUTHORITY,
    rids: [u32; 6],
}

static TRUSTED_INSTALLER: ServiceSid = ServiceSid {
    revision: SID_REVISION as u8,
    count: 6,
    authority: SECURITY_NT_AUTHORITY,
    rids: [
        SECURITY_SERVICE_ID_BASE_RID as u32,
        SECURITY_TRUSTED_INSTALLER_RID1,
        SECURITY_TRUSTED_INSTALLER_RID2,
        SECURITY_TRUSTED_INSTALLER_RID3,
        SECURITY_TRUSTED_INSTALLER_RID4,
        SECURITY_TRUSTED_INSTALLER_RID5,
    ],
};

pub(super) struct Principal(SE_SID);

impl Principal {
    pub(super) fn current() -> Option<Self> {
        let mut token = ptr::null_mut();
        // SAFETY: The pseudo-handle is for this process; token is writable.
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            return None;
        }
        // SAFETY: OpenProcessToken succeeded and transferred ownership.
        let token = unsafe { OwnedHandle::from_raw_handle(token) };
        let mut info = SE_TOKEN_USER::default();
        let mut length = 0;
        // SAFETY: SE_TOKEN_USER is the aligned Windows buffer for TOKEN_USER
        // and its maximum-size SID. The handle and outputs remain live.
        if unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                ptr::from_mut(&mut info).cast(),
                size_of::<SE_TOKEN_USER>() as u32,
                &mut length,
            )
        } == 0
        {
            return None;
        }
        let mut sid = SE_SID::default();
        // SAFETY: On success TokenUser contains a SID inside info; copy it
        // before info moves/drops. SE_SID fits the longest valid SID.
        let copied = unsafe {
            CopySid(
                size_of_val(&sid) as u32,
                ptr::from_mut(&mut sid).cast(),
                info.Anonymous1.User.Sid,
            )
        };
        (copied != 0).then_some(Self(sid))
    }

    // SAFETY: sid points at a complete validated SID for the duration of this call.
    unsafe fn trusts_sid(&self, sid: PSID) -> bool {
        // SAFETY: These are read-only comparisons. self owns a copied token SID
        // and TRUSTED_INSTALLER has the Win32 SID layout with six sub-authorities.
        unsafe {
            EqualSid(sid, ptr::from_ref(&self.0).cast_mut().cast()) != 0
                || IsWellKnownSid(sid, WinLocalSystemSid) != 0
                || IsWellKnownSid(sid, WinBuiltinAdministratorsSid) != 0
                || EqualSid(sid, ptr::from_ref(&TRUSTED_INSTALLER).cast_mut().cast()) != 0
        }
    }

    pub(super) fn trusted(&self, path: &Path, _metadata: &fs::Metadata, kind: Entry) -> bool {
        let access = READ_CONTROL
            | FILE_READ_ATTRIBUTES
            | if kind == Entry::Binary {
                FILE_EXECUTE
            } else {
                0
            };
        let Ok(file) = fs::OpenOptions::new()
            .access_mode(access)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
        else {
            return false;
        };
        // Bind the attributes, resolved local path, volume and DACL to one
        // handle instead of relying on an earlier path-based metadata lookup.
        let Ok(metadata) = file.metadata() else {
            return false;
        };
        let kind_matches = match kind {
            Entry::Binary => metadata.is_file(),
            Entry::Ancestor | Entry::Directory => metadata.is_dir(),
        };
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || !kind_matches
            || !matches_local_path(&file, path)
        {
            return false;
        }
        let mut flags = 0;
        // SAFETY: The handle is live, flags is writable, and no strings or
        // other optional volume information are requested.
        let ok = unsafe {
            GetVolumeInformationByHandleW(
                file.as_raw_handle(),
                ptr::null_mut(),
                0,
                ptr::null_mut(),
                ptr::null_mut(),
                &mut flags,
                ptr::null_mut(),
                0,
            )
        };
        ok != 0
            && flags & FILE_PERSISTENT_ACLS != 0
            && Descriptor::of(&file).is_some_and(|descriptor| descriptor.trusted(self, kind))
    }
}

fn matches_local_path(file: &fs::File, path: &Path) -> bool {
    let input = path.as_os_str().as_encoded_bytes();
    let disk = input.strip_prefix(br"\\?\").unwrap_or(input);
    let [drive, b':', b'\\', rest @ ..] = disk else {
        return false;
    };
    // No alternate streams or Win32 filename normalization. Accept both
    // ordinary absolute drive paths and their extended-length counterparts.
    if !drive.is_ascii_alphabetic()
        || rest.contains(&b':')
        || (!rest.is_empty()
            && rest
                .split(|b| *b == b'\\')
                .any(|name| name.is_empty() || name.ends_with(b".") || name.ends_with(b" ")))
    {
        return false;
    }
    // The normalized GUID path must name the *same volume-relative path*.
    // Network shares have no local volume GUID; a SUBST drive to a subtree
    // cannot masquerade as a protected volume root. Also excludes 8.3 aliases.
    const VOLUME_PREFIX: usize = br"\\?\Volume{00000000-0000-0000-0000-000000000000}".len();
    let mut small = [0u16; 320];
    let mut long;
    // Windows OsStr's encoded byte length bounds the number of UTF-16 units.
    let capacity = VOLUME_PREFIX + 1 + rest.len() + 1;
    let buffer: &mut [u16] = if capacity <= small.len() {
        &mut small
    } else if capacity <= u16::MAX as usize {
        long = vec![0; capacity];
        &mut long
    } else {
        return false;
    };
    // SAFETY: The live handle identifies the inspected object. The writable
    // buffer's count is in WCHARs; oversized/failed results are not consumed.
    let n = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            VOLUME_NAME_GUID,
        )
    } as usize;
    if n <= VOLUME_PREFIX || n >= buffer.len() {
        return false;
    }
    // Only skip the ASCII namespace prefix and drive letter/colon. Preserve
    // non-ASCII code units; an uncertain spelling is not an approval.
    let suffix = path
        .as_os_str()
        .encode_wide()
        .skip(input.len() - rest.len() - 1);
    fn fold_ascii(c: u16) -> u16 {
        if (u16::from(b'A')..=u16::from(b'Z')).contains(&c) {
            c + 32
        } else {
            c
        }
    }
    buffer[VOLUME_PREFIX..n]
        .iter()
        .copied()
        .map(fold_ascii)
        .eq(suffix.map(fold_ascii))
}

struct Descriptor(PSECURITY_DESCRIPTOR);

impl Drop for Descriptor {
    fn drop(&mut self) {
        // SAFETY: Both GetSecurityInfo and the test SDDL converter transfer
        // ownership of a LocalAlloc allocation, freed exactly once here.
        unsafe { LocalFree(self.0) };
    }
}

impl Descriptor {
    fn of(file: &fs::File) -> Option<Self> {
        let mut descriptor = ptr::null_mut();
        // SAFETY: The file handle has READ_CONTROL. Only the owning descriptor
        // pointer is requested; its constituent pointers are borrowed below.
        let status = unsafe {
            GetSecurityInfo(
                file.as_raw_handle(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut descriptor,
            )
        };
        if status == ERROR_SUCCESS && !descriptor.is_null() {
            Some(Self(descriptor))
        } else {
            None
        }
    }

    fn trusted(&self, principal: &Principal, kind: Entry) -> bool {
        let (mut owner, mut acl) = (ptr::null_mut(), ptr::null_mut());
        let (mut present, mut defaulted) = (0, 0);
        // SAFETY: self owns the OS-produced descriptor. Interior pointers are
        // used only after successful lookups and validation, while self lives.
        unsafe {
            if IsValidSecurityDescriptor(self.0) == 0
                || GetSecurityDescriptorOwner(self.0, &mut owner, &mut defaulted) == 0
                || owner.is_null()
                || IsValidSid(owner) == 0
                || !principal.trusts_sid(owner)
                || GetSecurityDescriptorDacl(self.0, &mut present, &mut acl, &mut defaulted) == 0
                || present == 0
                || acl.is_null()
                || IsValidAcl(acl) == 0
            {
                return false;
            }
            // A real empty DACL grants nobody access; an absent/NULL DACL
            // above grants everybody access. An owner's implicit rights are
            // safe only because the owner passed the independent SID allowlist.
            (0..u32::from((*acl).AceCount)).all(|i| {
                let mut ace = ptr::null_mut();
                GetAce(acl, i, &mut ace) != 0
                    && !ace.is_null()
                    && trusted_ace(ace.cast(), principal, kind)
            })
        }
    }
}

// SAFETY: header is a DWORD-aligned ACE from GetAce in a validated, live DACL.
unsafe fn trusted_ace(header: *const ACE_HEADER, principal: &Principal, kind: Entry) -> bool {
    // SAFETY: Read the fixed ACE header before interpreting any variable data.
    let header_value = unsafe { *header };
    let flags = u32::from(header_value.AceFlags);
    if flags & INHERIT_ONLY_ACE != 0 {
        return true; // Not effective here. The actual child is checked separately.
    }
    if flags
        & !(OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE | NO_PROPAGATE_INHERIT_ACE | INHERITED_ACE)
        != 0
    {
        return false;
    }
    let is_allow = match u32::from(header_value.AceType) {
        ACCESS_DENIED_ACE_TYPE => false,
        ACCESS_ALLOWED_ACE_TYPE => true,
        _ => return false, // Object-specific, callback/conditional or unknown.
    };
    // Basic allow and deny ACEs have the same mask/SID layout.
    const SID_START: usize = offset_of!(ACCESS_ALLOWED_ACE, SidStart);
    const SID_PREFIX: usize = offset_of!(SID, SubAuthority);
    let size = usize::from(header_value.AceSize);
    if size < SID_START + SID_PREFIX {
        return false;
    }
    // SAFETY: The fixed mask and SID prefix are within AceSize. Validate the
    // entire variable-length SID before allowing any native SID comparison.
    unsafe {
        let allowed = header.cast::<ACCESS_ALLOWED_ACE>();
        let sid = header.byte_add(SID_START).cast::<SID>();
        let count = usize::from((*sid).SubAuthorityCount);
        let sid = sid.cast_mut().cast();
        if SID_START + SID_PREFIX + count * size_of::<u32>() != size || IsValidSid(sid) == 0 {
            return false;
        }
        if !is_allow {
            // Never subtract denies from an allow: group memberships and
            // ordering are not simulated. A basic deny cannot add a writer.
            return true;
        }
        let mut harmless =
            FILE_GENERIC_READ | FILE_GENERIC_EXECUTE | GENERIC_READ | GENERIC_EXECUTE;
        if kind == Entry::Ancestor {
            // Creating unrelated names does not replace an existing child;
            // DELETE_CHILD on the parent and DELETE on the child are NOT safe.
            harmless |= FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY;
        }
        (*allowed).Mask & !harmless == 0 || principal.trusts_sid(sid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{ffi::CStr, path::PathBuf};
    use windows_sys::Win32::Security::{
        Authorization::{
            ConvertSidToStringSidA, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SDDL_REVISION_1,
        },
        PROTECTED_DACL_SECURITY_INFORMATION, SetFileSecurityW,
    };

    fn descriptor(sddl: &str) -> Descriptor {
        let text: Vec<_> = sddl.encode_utf16().chain([0]).collect();
        let mut sd = ptr::null_mut();
        // SAFETY: text is NUL-terminated. The converter returns an owned
        // LocalAlloc descriptor through sd; Descriptor owns its cleanup.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                text.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                ptr::null_mut(),
            )
        };
        assert_ne!(ok, 0, "SDDL {sddl}: {}", std::io::Error::last_os_error());
        Descriptor(sd)
    }

    fn current_sid(principal: &Principal) -> String {
        let mut text = ptr::null_mut();
        // SAFETY: This is a valid copied token SID and a writable out-pointer.
        assert_ne!(
            unsafe {
                ConvertSidToStringSidA(ptr::from_ref(&principal.0).cast_mut().cast(), &mut text)
            },
            0
        );
        // SAFETY: The converter returned a NUL-terminated ASCII SID. Take a
        // Rust copy before freeing that LocalAlloc string exactly once.
        unsafe {
            let sid = CStr::from_ptr(text.cast()).to_str().unwrap().to_owned();
            LocalFree(text.cast());
            sid
        }
    }

    #[test]
    fn canonical_owners_and_writers_are_independent() {
        let principal = Principal::current().unwrap();
        let user = current_sid(&principal);
        let installer = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
        for sid in [user.as_str(), "SY", "BA", installer] {
            assert!(
                descriptor(&format!("O:{sid}D:(A;;FA;;;{sid})")).trusted(&principal, Entry::Binary),
                "{sid}"
            );
        }
        for sddl in [
            "O:BUD:(A;;FA;;;BU)",
            "O:BUD:(A;;FA;;;SY)",
            "O:SYD:(A;;FA;;;BU)",
            "O:SY",
            "O:SYD:NO_ACCESS_CONTROL",
        ] {
            assert!(
                !descriptor(sddl).trusted(&principal, Entry::Binary),
                "{sddl}"
            );
        }
        assert!(descriptor("O:SYD:").trusted(&principal, Entry::Binary));
    }

    #[test]
    fn only_effective_understood_read_grants_are_harmless_on_the_install() {
        let principal = Principal::current().unwrap();
        assert!(
            descriptor("O:BAD:(D;;GW;;;BU)(A;OICIIO;GA;;;WD)(A;;FRFX;;;AU)")
                .trusted(&principal, Entry::Directory)
        );
        assert!(!descriptor("O:BAD:(D;;GW;;;BU)(A;;GW;;;BU)").trusted(&principal, Entry::Binary));
        assert!(
            !descriptor("O:BAD:(OA;;FR;11111111-1111-1111-1111-111111111111;;BU)")
                .trusted(&principal, Entry::Binary)
        );
        for mask in [
            "0x10",
            "0x100",
            "0x40",
            "SD",
            "WD",
            "WO",
            "GW",
            "GA",
            "0x2000000",
        ] {
            let sd = descriptor(&format!("O:SYD:(A;;{mask};;;BU)"));
            assert!(!sd.trusted(&principal, Entry::Ancestor), "ancestor {mask}");
            assert!(
                !sd.trusted(&principal, Entry::Directory),
                "directory {mask}"
            );
            assert!(!sd.trusted(&principal, Entry::Binary), "binary {mask}");
        }
    }

    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn set_dacl(path: &Path, sddl: &str) {
        let sd = descriptor(sddl);
        let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: This NUL-terminated path is a private test fixture. Replace
        // only its DACL (not its owner), from a live native descriptor.
        let ok = unsafe {
            SetFileSecurityW(
                name.as_ptr(),
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                sd.0,
            )
        };
        assert_ne!(ok, 0, "set DACL: {}", std::io::Error::last_os_error());
    }

    #[test]
    fn native_file_and_directory_acl_changes_are_observed() {
        let principal = Principal::current().unwrap();
        let user = current_sid(&principal);
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("junban-trust-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = Fixture(root);
        set_dacl(&root.0, &format!("D:P(A;OICI;FA;;;{user})"));
        let dir = root.0.join("install");
        fs::create_dir(&dir).unwrap();
        let file = dir.join("example.exe");
        fs::write(&file, b"ACL fixture; never executed").unwrap();
        let check =
            |path: &Path, kind| principal.trusted(path, &fs::symlink_metadata(path).unwrap(), kind);
        assert!(check(&dir, Entry::Directory));
        assert!(check(&file, Entry::Binary));
        set_dacl(&dir, &format!("D:P(A;OICI;FA;;;{user})(A;OIIO;0x2;;;BU)"));
        assert!(check(&dir, Entry::Directory));
        let inherited = dir.join("inherited");
        fs::write(&inherited, b"ACL fixture").unwrap();
        assert!(!check(&inherited, Entry::Binary));
        let base = format!("D:P(A;;FA;;;{user})");
        for mask in ["0x2", "0x4"] {
            set_dacl(&dir, &format!("{base}(A;;{mask};;;BU)"));
            assert!(check(&dir, Entry::Ancestor));
            assert!(!check(&dir, Entry::Directory));
            set_dacl(&file, &format!("{base}(A;;{mask};;;BU)"));
            assert!(!check(&file, Entry::Binary));
        }
        set_dacl(&dir, &format!("{base}(A;;0x40;;;BU)"));
        assert!(!check(&dir, Entry::Ancestor));
        set_dacl(&file, &base);
        assert!(check(&file, Entry::Binary));
        // The writer set is secure, but this principal cannot launch the host.
        set_dacl(&file, &format!("D:P(D;;0x20;;;{user})(A;;FA;;;{user})"));
        assert!(!check(&file, Entry::Binary));
    }
}

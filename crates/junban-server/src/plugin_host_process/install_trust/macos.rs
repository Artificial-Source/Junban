//! Darwin's `getattrlist(2)` returns `ATTR_CMN_EXTENDED_SECURITY` as a native
//! `kauth_filesec` (`<sys/attr.h>`, `<sys/kauth.h>`). Request just this one
//! attribute, so an unsupported attribute is an error, not a silently omitted
//! field. An empty security attribute on a supporting volume means no ACL.

use std::{
    fs::OpenOptions,
    mem::{MaybeUninit, size_of, size_of_val},
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::Path,
};

// Length word, attrreference, then kauth_filesec up to (but not including)
// its variable-length ACE array. getattrlist aligns attributes to four bytes.
#[repr(C)]
#[derive(Default)]
struct Header {
    length: u32,
    data_offset: i32,
    data_length: u32,
    magic: u32,
    _owner_and_group_guids: [u8; 32],
    entry_count: u32,
    acl_flags: u32,
}

#[repr(C)]
struct Ace {
    principal: [u8; 16],
    flags: u32,
    rights: u32,
}

#[repr(C)]
struct Reply {
    header: Header,
    entries: [MaybeUninit<Ace>; 128], // KAUTH_ACL_MAX_ENTRIES
}

const FILESEC_MAGIC: u32 = 0x012c_c16d;
const NO_ACL: u32 = u32::MAX;
const KIND: u32 = 0xf;
const PERMIT: u32 = 1;
const DENY: u32 = 2;
const ONLY_INHERIT: u32 = 1 << 8;
// KAUTH_ACE_INHERITED, FILE_INHERIT, DIRECTORY_INHERIT, LIMIT_INHERIT, ONLY_INHERIT.
const INHERITANCE_FLAGS: u32 = 0x1f0;
// <sys/acl.h>: read data/list, execute/search, read attributes, read extended
// attributes, read security, synchronize. Every other vnode permission in
// bits 1..=13 modifies data, children, attributes, security or ownership.
const READ_ONLY: u32 = (1 << 1) | (1 << 3) | (1 << 7) | (1 << 9) | (1 << 11) | (1 << 20);
const VNODE_RIGHTS: u32 = 0x3ffe | (1 << 20);

// <membership.h>; uuid_t in a C parameter decays to a pointer to 16 bytes.
#[allow(unsafe_code)]
unsafe extern "C" {
    fn mbr_uuid_to_id(uuid: *const u8, id: *mut libc::id_t, kind: *mut libc::c_int) -> libc::c_int;
}

impl Ace {
    fn trusted(&self, uid: libc::uid_t) -> bool {
        if self.flags & !(KIND | INHERITANCE_FLAGS) != 0 {
            return false;
        }
        if self.flags & ONLY_INHERIT != 0 {
            return true; // applies only to future children; existing children are checked separately
        }
        match self.flags & KIND {
            DENY => return true, // never rely on a deny to cancel a less-trusted allow
            PERMIT if self.rights & !VNODE_RIGHTS == 0 => (),
            _ => return false,
        }
        if self.rights & !READ_ONLY == 0 {
            return true;
        }
        let (mut id, mut kind) = (0, -1);
        // SAFETY: principal is a complete UUID; both out-pointers are valid
        // and used only on success. UID/GID namespaces must remain distinct.
        #[allow(unsafe_code)]
        let resolved = unsafe { mbr_uuid_to_id(self.principal.as_ptr(), &mut id, &mut kind) };
        resolved == 0 && ((kind == 0 && (id == 0 || id == uid)) || (kind == 1 && id == 80))
    }
}

pub(super) fn acl_trusted(path: &Path, uid: libc::uid_t) -> bool {
    let Ok(file) = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    else {
        return false;
    };
    let fd = file.as_raw_fd();
    // SAFETY: fd stays open through both calls. Only an affirmative capability
    // lets us interpret an absent ACL as benign, including on mounted volumes.
    #[allow(unsafe_code)]
    if unsafe { libc::fpathconf(fd, libc::_PC_EXTENDED_SECURITY_NP) } != 1 {
        return false;
    }
    let mut attrs = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: libc::ATTR_CMN_EXTENDED_SECURITY,
        volattr: 0,
        dirattr: 0,
        fileattr: 0,
        forkattr: 0,
    };
    let mut reply = Reply {
        header: Header::default(),
        entries: [const { MaybeUninit::uninit() }; 128],
    };
    // SAFETY: native-layout buffers remain live for this synchronous syscall.
    // REPORT_FULLSIZE lets us distinguish truncation from a complete reply.
    #[allow(unsafe_code)]
    let status = unsafe {
        libc::fgetattrlist(
            fd,
            (&raw mut attrs).cast(),
            (&raw mut reply).cast(),
            size_of::<Reply>(),
            libc::FSOPT_REPORT_FULLSIZE,
        )
    };
    let h = &reply.header;
    const REFERENCE: usize = size_of::<libc::attrreference_t>();
    const PREFIX: usize = size_of::<u32>() + REFERENCE;
    if status != 0
        || h.data_offset != REFERENCE as i32
        || (h.length as usize).checked_sub(PREFIX) != Some(h.data_length as usize)
    {
        return false;
    }
    if h.data_length == 0 {
        return true;
    }
    // The two public ACL flags specify deferred/disabled inheritance. Do not
    // interpret filesystem-private or unfamiliar flags as an ordinary ACL.
    if h.magic != FILESEC_MAGIC || h.acl_flags & !((1 << 16) | (1 << 17)) != 0 {
        return false;
    }
    let count = if h.entry_count == NO_ACL {
        0
    } else {
        h.entry_count
    };
    let Some(entries) = reply.entries.get(..count as usize) else {
        return false;
    };
    if h.length as usize != size_of::<Header>() + size_of_val(entries) {
        return false;
    }
    entries.iter().all(|slot| {
        // SAFETY: the checked variable offset, total length and entry count
        // cover this complete ACE. Its C fields admit every bit pattern.
        #[allow(unsafe_code)]
        let ace = unsafe { slot.assume_init_ref() };
        ace.trusted(uid)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{DirBuilderExt, MetadataExt},
        path::PathBuf,
        process::Command,
    };

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("junban-acl-{}", uuid::Uuid::new_v4()));
            fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
            let fixture = Self(path);
            chmod(&fixture.0, &["-N"]);
            fixture
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn chmod(path: &Path, args: &[&str]) {
        let result = Command::new("/bin/chmod")
            .args(args)
            .arg(path)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }

    #[test]
    fn plain_files_and_only_trusted_writers_pass() {
        let fixture = Fixture::new();
        let file = fixture.0.join("file");
        fs::write(&file, b"").unwrap();
        let uid = fs::metadata(&file).unwrap().uid();
        assert!(acl_trusted(&file, uid));
        assert!(!acl_trusted(&fixture.0.join("missing"), uid));
        let user = Command::new("/usr/bin/id").arg("-un").output().unwrap();
        assert!(user.status.success());
        let user = std::str::from_utf8(&user.stdout).unwrap().trim();
        for ace in [
            "group:everyone allow read,readattr,readextattr,readsecurity",
            "group:everyone deny write",
            "group:admin allow write,delete",
            "user:root allow writesecurity",
            &format!("user:{user} allow append"),
        ] {
            chmod(&file, &["+a", ace]);
            assert!(acl_trusted(&file, uid), "{ace}");
        }
    }

    #[test]
    fn weaker_writers_are_rejected_for_each_mutating_right() {
        let fixture = Fixture::new();
        let uid = fs::metadata(&fixture.0).unwrap().uid();
        for right in [
            "write",
            "append",
            "delete",
            "writeattr",
            "writeextattr",
            "writesecurity",
            "chown",
        ] {
            let path = fixture.0.join(right);
            fs::write(&path, b"").unwrap();
            chmod(&path, &["+a", "group:admin allow read"]);
            chmod(&path, &["+a#", "1", &format!("group:staff allow {right}")]);
            assert!(!acl_trusted(&path, uid), "{right}");
        }
        for right in ["add_file", "add_subdirectory", "delete_child"] {
            let path = fixture.0.join(right);
            fs::create_dir(&path).unwrap();
            chmod(&path, &["+a", &format!("group:everyone allow {right}")]);
            assert!(!acl_trusted(&path, uid), "{right}");
        }
    }

    #[test]
    fn inherit_only_is_ignored_on_parent_but_effective_on_child() {
        let fixture = Fixture::new();
        let uid = fs::metadata(&fixture.0).unwrap().uid();
        chmod(
            &fixture.0,
            &["+a", "group:staff allow add_file,file_inherit,only_inherit"],
        );
        assert!(acl_trusted(&fixture.0, uid));
        let child = fixture.0.join("inherited");
        fs::write(&child, b"").unwrap();
        assert!(!acl_trusted(&child, uid));
    }
}

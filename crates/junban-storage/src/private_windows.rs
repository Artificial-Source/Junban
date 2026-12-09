//! Handle-based Windows file publication for private exports; preserve exclusive
//! staging and destination identity across rename and cleanup.

use std::{
    fs::{File, OpenOptions},
    io,
    mem::{offset_of, size_of},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle},
    },
    path::Path,
    ptr::{self, from_ref},
};
use windows_sys::{
    Wdk::{
        Foundation::OBJECT_ATTRIBUTES,
        Storage::FileSystem::{
            FILE_CREATE, FILE_DISPOSITION_INFORMATION, FILE_FS_ATTRIBUTE_INFORMATION,
            FILE_INFORMATION_CLASS, FILE_NON_DIRECTORY_FILE, FILE_RENAME_INFORMATION,
            FILE_RENAME_INFORMATION_0, FILE_SYNCHRONOUS_IO_NONALERT, FileDispositionInformation,
            FileFsAttributeInformation, FileRenameInformation, NtCreateFile,
            NtQueryVolumeInformationFile, NtSetInformationFile,
        },
    },
    Win32::{
        Foundation::{
            HANDLE, NTSTATUS, OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, RtlNtStatusToDosError,
            UNICODE_STRING,
        },
        Storage::FileSystem::{
            DELETE, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_REPARSE_POINT,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_WRITE,
            FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE, SYNCHRONIZE,
        },
        System::{IO::IO_STATUS_BLOCK, SystemServices::FILE_PERSISTENT_ACLS},
    },
};

/// Copy completed bytes from a trusted private directory to the destination volume.
/// Only a single normal filename is considered at each no-replace publication attempt.
pub fn publish_private_copy(
    directory: &Path,
    completed: &Path,
    names: impl IntoIterator<Item = String>,
) -> io::Result<String> {
    // This pathname is in the application's private staging directory, never Downloads.
    let mut source = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(completed)?;
    let metadata = source.metadata()?;
    if !metadata.is_file()
        || metadata.len() == 0
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return Err(io::Error::other("empty or invalid export"));
    }
    let dir = open_directory(directory)?;
    require_private_file_support(&dir)?;
    let temp = format!(".junban-export-{}.part", uuid::Uuid::new_v4());
    let mut pending = Pending::new(&dir, &temp)?;
    io::copy(&mut source, &mut pending.file)?;
    pending.file.sync_all()?;
    for name in names {
        match rename_in_parent(&pending.file, &name) {
            Ok(()) => {
                pending.published = true;
                pending
                    .file
                    .sync_all()
                    .map_err(crate::uncertain_durability)?;
                return Ok(name);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("too many files with that name"))
}

/// Create a staging directory for a path-based writer under trusted app-local data.
pub fn create_private_export_stage(path: &Path) -> io::Result<()> {
    crate::ensure_private_file_parent(path)?;
    require_private_file_support(&open_directory(crate::file_parent(path))?)?;
    crate::create_private_directory(path)
}

fn open_directory(directory: &Path) -> io::Result<File> {
    let dir = OpenOptions::new()
        .access_mode(FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(directory)?;
    if !dir.metadata()?.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotADirectory,
            "not a directory",
        ));
    }
    Ok(dir)
}

fn require_private_file_support(dir: &File) -> io::Result<()> {
    const _: () = assert!(offset_of!(FILE_FS_ATTRIBUTE_INFORMATION, FileSystemAttributes) == 0);
    // Fixed header followed by room for a 256-unit filesystem name.
    let mut reply = [0_u32; 131];
    let mut status_block = IO_STATUS_BLOCK::default();
    // SAFETY: dir is synchronous, and reply is aligned, writable, and large enough for
    // the fixed header. The volume query uses the opened object, not a second pathname.
    #[allow(unsafe_code)]
    let status = unsafe {
        NtQueryVolumeInformationFile(
            dir.as_raw_handle(),
            &mut status_block,
            reply.as_mut_ptr().cast(),
            size_of::<[u32; 131]>() as u32,
            FileFsAttributeInformation,
        )
    };
    nt_result(status)?;
    if reply[0] & FILE_PERSISTENT_ACLS == 0 {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "the export volume does not support private files",
        ));
    }
    Ok(())
}

struct Pending {
    file: File,
    published: bool,
}

impl Pending {
    fn new(dir: &File, name: &str) -> io::Result<Self> {
        let (mut name_buf, len) = leaf_name(name)?;
        let unicode = UNICODE_STRING {
            Length: len as u16,
            MaximumLength: len as u16,
            Buffer: name_buf.as_mut_ptr(),
        };
        crate::with_private_descriptor(windows_sys::w!("D:P(A;;FA;;;OW)"), |descriptor| {
            let attributes = OBJECT_ATTRIBUTES {
                Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
                RootDirectory: dir.as_raw_handle(),
                ObjectName: &unicode,
                Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
                SecurityDescriptor: descriptor.cast(),
                SecurityQualityOfService: ptr::null(),
            };
            let mut handle = ptr::null_mut();
            let mut status_block = IO_STATUS_BLOCK::default();
            // SAFETY: the still-open directory pins the target directory. All inputs are live
            // and both out-pointers are writable. FILE_CREATE is atomic and never opens an
            // existing name; the file starts with the protected descriptor and no sharing.
            #[allow(unsafe_code)]
            let status = unsafe {
                NtCreateFile(
                    &mut handle,
                    FILE_GENERIC_WRITE | DELETE,
                    &attributes,
                    &mut status_block,
                    ptr::null(),
                    FILE_ATTRIBUTE_NORMAL,
                    0,
                    FILE_CREATE,
                    FILE_NON_DIRECTORY_FILE | FILE_SYNCHRONOUS_IO_NONALERT,
                    ptr::null(),
                    0,
                )
            };
            nt_result(status)?;
            // SAFETY: successful NtCreateFile returns an owned handle; File closes it once.
            #[allow(unsafe_code)]
            let file = unsafe { File::from_raw_handle(handle) };
            Ok(Self {
                file,
                published: false,
            })
        })
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        if !self.published {
            let _ = set_information(
                &self.file,
                FileDispositionInformation,
                &FILE_DISPOSITION_INFORMATION { DeleteFile: true },
            );
        }
    }
}

#[repr(C)]
struct Rename {
    flags: FILE_RENAME_INFORMATION_0,
    root: HANDLE,
    len: u32,
    name: [u16; 256],
}

const _: () = {
    assert!(offset_of!(Rename, root) == offset_of!(FILE_RENAME_INFORMATION, RootDirectory));
    assert!(offset_of!(Rename, len) == offset_of!(FILE_RENAME_INFORMATION, FileNameLength));
    assert!(offset_of!(Rename, name) == offset_of!(FILE_RENAME_INFORMATION, FileName));
};

fn rename_in_parent(file: &File, name: &str) -> io::Result<()> {
    let (name, len) = leaf_name(name)?;
    // A simple relative name and null root mean a rename within this handle's
    // existing directory, without opening either the source or parent by name.
    let info = Rename {
        flags: FILE_RENAME_INFORMATION_0 { Flags: 0 },
        root: ptr::null_mut(),
        len,
        name,
    };
    set_information(file, FileRenameInformation, &info)
}

fn leaf_name(name: &str) -> io::Result<([u16; 256], u32)> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "not a single Windows filename");
    if name.is_empty() || name.ends_with(['.', ' ']) || name.contains(['\\', '/', ':', '\0']) {
        return Err(invalid());
    }
    let mut units = [0; 256];
    let mut len = 0;
    for unit in name.encode_utf16() {
        if len == 255 {
            return Err(invalid());
        }
        units[len] = unit;
        len += 1;
    }
    Ok((units, (len * size_of::<u16>()) as u32))
}

fn set_information<T>(file: &File, class: FILE_INFORMATION_CLASS, info: &T) -> io::Result<()> {
    let mut status_block = IO_STATUS_BLOCK::default();
    // SAFETY: the private callers supply the initialized C structure for this class.
    // The synchronous handle and buffers remain valid throughout the call.
    #[allow(unsafe_code)]
    let status = unsafe {
        NtSetInformationFile(
            file.as_raw_handle(),
            &mut status_block,
            from_ref(info).cast(),
            size_of::<T>() as u32,
            class,
        )
    };
    nt_result(status)
}

fn nt_result(status: NTSTATUS) -> io::Result<()> {
    if status >= 0 {
        return Ok(());
    }
    // SAFETY: this function accepts an NTSTATUS by value and takes no pointers.
    #[allow(unsafe_code)]
    let error = unsafe { RtlNtStatusToDosError(status) };
    Err(io::Error::from_raw_os_error(error.cast_signed()))
}

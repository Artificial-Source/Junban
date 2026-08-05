use std::{
    io,
    mem::size_of,
    os::windows::io::{AsHandle, AsRawHandle},
};

use windows_spawn::Job;
use windows_sys::Win32::System::JobObjects::{
    JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_JOB_MEMORY,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    QueryInformationJobObject, SetInformationJobObject,
};

const REQUIRED_LIMIT_FLAGS: u32 = JOB_OBJECT_LIMIT_PROCESS_MEMORY
    | JOB_OBJECT_LIMIT_JOB_MEMORY
    | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
    | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WindowsJobLimits {
    pub limit_flags: u32,
    pub process_memory_bytes: u64,
    pub job_memory_bytes: u64,
    pub active_process_limit: u32,
}

pub fn configure_and_verify(job: &Job, expected_bytes: u64) -> io::Result<WindowsJobLimits> {
    let memory = usize::try_from(expected_bytes).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "plugin-host Job memory limit exceeds ULONG_PTR",
        )
    })?;
    let mut information = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    information.BasicLimitInformation.LimitFlags = REQUIRED_LIMIT_FLAGS;
    information.BasicLimitInformation.ActiveProcessLimit = 1;
    information.ProcessMemoryLimit = memory;
    information.JobMemoryLimit = memory;
    let length = information_length()?;

    // SAFETY: `job` owns a valid Job Object handle; `information` has the exact
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION layout and remains readable for `length` bytes.
    let configured = unsafe {
        SetInformationJobObject(
            job.as_handle().as_raw_handle(),
            JobObjectExtendedLimitInformation,
            std::ptr::addr_of!(information).cast(),
            length,
        )
    };
    if configured == 0 {
        return Err(io::Error::last_os_error());
    }
    verify(job, expected_bytes)
}

pub fn query(job: &Job) -> io::Result<WindowsJobLimits> {
    let mut information = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    let mut returned = 0_u32;
    let length = information_length()?;

    // SAFETY: `job` owns a valid Job Object handle; `information` is writable
    // for exactly `length` bytes and `returned` is valid writable u32 storage.
    let queried = unsafe {
        QueryInformationJobObject(
            job.as_handle().as_raw_handle(),
            JobObjectExtendedLimitInformation,
            std::ptr::addr_of_mut!(information).cast(),
            length,
            std::ptr::addr_of_mut!(returned),
        )
    };
    if queried == 0 {
        return Err(io::Error::last_os_error());
    }
    if returned != length {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "plugin-host Job limit readback length mismatch",
        ));
    }
    Ok(WindowsJobLimits {
        limit_flags: information.BasicLimitInformation.LimitFlags,
        process_memory_bytes: information.ProcessMemoryLimit as u64,
        job_memory_bytes: information.JobMemoryLimit as u64,
        active_process_limit: information.BasicLimitInformation.ActiveProcessLimit,
    })
}

pub fn verify(job: &Job, expected_bytes: u64) -> io::Result<WindowsJobLimits> {
    let limits = query(job)?;
    if limits.limit_flags != REQUIRED_LIMIT_FLAGS
        || limits.process_memory_bytes != expected_bytes
        || limits.job_memory_bytes != expected_bytes
        || limits.active_process_limit != 1
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "plugin-host Job limit readback mismatch",
        ));
    }
    Ok(limits)
}

fn information_length() -> io::Result<u32> {
    u32::try_from(size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>()).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "plugin-host Job limit structure is too large",
        )
    })
}

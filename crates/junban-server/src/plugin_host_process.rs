//! Lazy, Wasmtime-free process boundary for one selected plugin-host profile.

use std::{
    io::{self, Read, Write},
    path::Path,
    process::{ExitStatus, Output},
    thread,
};

use junban_plugin_sdk::{RuntimeProfile, current_process_memory_bytes, plugin_host_bootstrap_args};

#[cfg(windows)]
mod windows_job;

/// Parent-owned writable end of the plugin host's protocol input.
#[derive(Debug)]
pub struct PluginHostStdin {
    #[cfg(unix)]
    inner: std::process::ChildStdin,
    #[cfg(windows)]
    inner: windows_spawn::ChildStdin,
}

impl Write for PluginHostStdin {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.inner.write(buffer)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

/// Parent-owned readable end of the plugin host's protocol output.
#[derive(Debug)]
pub struct PluginHostStdout {
    #[cfg(unix)]
    inner: std::process::ChildStdout,
    #[cfg(windows)]
    inner: windows_spawn::ChildStdout,
}

impl Read for PluginHostStdout {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.inner.read(buffer)
    }
}

/// Parent-owned readable end of the host's fixed diagnostic stream.
#[derive(Debug)]
pub struct PluginHostStderr {
    #[cfg(unix)]
    inner: std::process::ChildStderr,
    #[cfg(windows)]
    inner: windows_spawn::ChildStderr,
}

impl Read for PluginHostStderr {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.inner.read(buffer)
    }
}

/// One child and all process-containment ownership needed to reap it exactly once.
#[derive(Debug)]
pub struct PluginHostChild {
    #[cfg(unix)]
    child: std::process::Child,
    #[cfg(windows)]
    child: windows_spawn::Child,
    // Retain the configured Job until after the process handle is reaped.
    #[cfg(windows)]
    job: windows_spawn::Job,
    stdin: Option<PluginHostStdin>,
    stdout: Option<PluginHostStdout>,
    stderr: Option<PluginHostStderr>,
    runtime_profile: RuntimeProfile,
    process_memory_bytes: u64,
}

impl PluginHostChild {
    #[must_use]
    pub fn id(&self) -> u32 {
        self.child.id()
    }

    #[must_use]
    pub const fn runtime_profile(&self) -> RuntimeProfile {
        self.runtime_profile
    }

    #[must_use]
    pub const fn process_memory_bytes(&self) -> u64 {
        self.process_memory_bytes
    }

    pub fn take_stdin(&mut self) -> Option<PluginHostStdin> {
        self.stdin.take()
    }

    pub fn take_stdout(&mut self) -> Option<PluginHostStdout> {
        self.stdout.take()
    }

    pub fn take_stderr(&mut self) -> Option<PluginHostStderr> {
        self.stderr.take()
    }

    pub fn kill(&mut self) -> io::Result<()> {
        #[cfg(unix)]
        {
            self.child.kill()
        }
        #[cfg(windows)]
        {
            self.job.terminate(1)
        }
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        self.child.try_wait()
    }

    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        drop(self.stdin.take());
        self.child.wait()
    }

    /// Close protocol input and wait for the OS to reap the child handle.
    pub fn reap(&mut self) -> io::Result<ExitStatus> {
        self.wait()
    }

    /// Wait while draining both bounded output pipes concurrently.
    pub fn wait_with_output(mut self) -> io::Result<Output> {
        drop(self.stdin.take());
        let stdout = self
            .stdout
            .take()
            .map(|mut stream| thread::spawn(move || drain(&mut stream)));
        let stderr = self
            .stderr
            .take()
            .map(|mut stream| thread::spawn(move || drain(&mut stream)));
        let status = self.wait();
        let stdout = join_reader(stdout);
        let stderr = join_reader(stderr);
        Ok(Output {
            status: status?,
            stdout: stdout?,
            stderr: stderr?,
        })
    }

    #[cfg(windows)]
    pub fn windows_job_limits(&self) -> io::Result<WindowsJobLimits> {
        windows_job::query(&self.job)
    }
}

impl Drop for PluginHostChild {
    fn drop(&mut self) {
        match self.try_wait() {
            Ok(Some(_)) => {}
            Ok(None) | Err(_) => {
                let _ = self.kill();
            }
        }
        let _ = self.wait();
    }
}

fn drain(reader: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn join_reader(reader: Option<thread::JoinHandle<io::Result<Vec<u8>>>>) -> io::Result<Vec<u8>> {
    match reader {
        Some(reader) => reader
            .join()
            .map_err(|_| io::Error::other("plugin-host output reader panicked"))?,
        None => Ok(Vec::new()),
    }
}

/// Spawn a host through the one exact platform containment boundary.
pub fn spawn_plugin_host(
    executable: &Path,
    runtime_profile: RuntimeProfile,
) -> io::Result<PluginHostChild> {
    if !executable.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "plugin-host executable must be absolute",
        ));
    }
    let process_memory_bytes = current_process_memory_bytes(runtime_profile).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::Unsupported,
            "plugin-host process-memory authority is unavailable on this platform",
        )
    })?;
    let arguments = plugin_host_bootstrap_args(runtime_profile).map_err(|_| {
        io::Error::new(
            io::ErrorKind::Unsupported,
            "plugin-host secure bootstrap is unavailable on this platform",
        )
    })?;

    #[cfg(unix)]
    {
        use std::process::{Command, Stdio};

        let mut child = Command::new(executable)
            .args(&arguments)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let stdin = child.stdin.take().ok_or_else(missing_pipe)?;
        let stdout = child.stdout.take().ok_or_else(missing_pipe)?;
        let stderr = child.stderr.take().ok_or_else(missing_pipe)?;
        Ok(PluginHostChild {
            child,
            stdin: Some(PluginHostStdin { inner: stdin }),
            stdout: Some(PluginHostStdout { inner: stdout }),
            stderr: Some(PluginHostStderr { inner: stderr }),
            runtime_profile,
            process_memory_bytes,
        })
    }

    #[cfg(windows)]
    {
        use windows_spawn::{Command, CreationFlags, SpawnOptions, Stdio};

        let job = windows_spawn::Job::create()?;
        windows_job::configure_and_verify(&job, process_memory_bytes)?;

        let mut command = Command::new(executable);
        command
            .args(&arguments)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let options = SpawnOptions::new()
            .job(&job)
            .creation_flags(CreationFlags::DEFAULT_ERROR_MODE | CreationFlags::NO_WINDOW);
        let suspended = command.spawn_suspended_with(options)?;
        // Recheck the exact authority while the primary thread is still suspended.
        windows_job::verify(&job, process_memory_bytes)?;
        let mut child = suspended.resume()?;
        let stdin = child.stdin.take().ok_or_else(missing_pipe)?;
        let stdout = child.stdout.take().ok_or_else(missing_pipe)?;
        let stderr = child.stderr.take().ok_or_else(missing_pipe)?;
        Ok(PluginHostChild {
            child,
            job,
            stdin: Some(PluginHostStdin { inner: stdin }),
            stdout: Some(PluginHostStdout { inner: stdout }),
            stderr: Some(PluginHostStderr { inner: stderr }),
            runtime_profile,
            process_memory_bytes,
        })
    }
}

fn missing_pipe() -> io::Error {
    io::Error::other("plugin-host process pipe was not created")
}

#[cfg(windows)]
pub use windows_job::WindowsJobLimits;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_executables_are_rejected_before_spawn() {
        let error = spawn_plugin_host(Path::new("junban-plugin-host"), RuntimeProfile::Rust)
            .expect_err("a relative executable must not reach process creation");
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
    }

    #[cfg(windows)]
    #[test]
    fn private_job_limits_round_trip_exactly() {
        let job = windows_spawn::Job::create().unwrap();
        let expected = current_process_memory_bytes(RuntimeProfile::Rust).unwrap();
        let configured = windows_job::configure_and_verify(&job, expected).unwrap();
        assert_eq!(configured, windows_job::query(&job).unwrap());
        assert_eq!(configured.process_memory_bytes, expected);
        assert_eq!(configured.job_memory_bytes, expected);
        assert_eq!(configured.active_process_limit, 1);
    }
}

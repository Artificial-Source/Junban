#![forbid(unsafe_code)]

use std::{
    io::{Read, Write},
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

use junban_plugin_sdk::{
    AuthorityFence, Capability, ChildFrame, HOST_FRAME_BYTES_MAX, HOST_PROTOCOL_NAME,
    HOST_PROTOCOL_VERSION, HostCallReply, HostCallRequest, InvocationOutcome, InvocationRequest,
    ParentFrame, Permission, PermissionScope, RuntimeLimits, RuntimeProfile, TypedParentMessage,
    UnscopedPermission, canonical_permission_hash, child_body_len, decode_child_frame,
    decode_host_call_request, decode_invocation_outcome, encode_parent_frame,
    inspect_component_for_runtime, private_body_types as body, validate_child_body,
};
use junban_server::plugin_host_process::{PluginHostChild, PluginHostStdin, spawn_plugin_host};
use sha2::{Digest, Sha256};

const SESSION: &str = "00000000-0000-4000-8000-000000000001";
const FRAME_TIMEOUT: Duration = Duration::from_secs(10);
const PROCESS_TIMEOUT: Duration = Duration::from_secs(10);
const RUST_COMPONENT: &[u8] =
    include_bytes!("../../junban-plugin-sdk/consumers/rust/rust-consumer.wasm");
const TYPESCRIPT_COMPONENT: &[u8] = include_bytes!(
    "../../junban-plugin-sdk/consumers/typescript/artifacts/typescript-consumer.wasm"
);

enum ReaderEvent {
    Message(ChildFrame, Vec<u8>),
    Eof,
    Error(String),
}

struct CappedHost {
    child: PluginHostChild,
    stdin: Option<PluginHostStdin>,
    frames: mpsc::Receiver<ReaderEvent>,
    stderr: mpsc::Receiver<Vec<u8>>,
    profile: RuntimeProfile,
    permission_hash: String,
    next_invocation: u64,
}

impl CappedHost {
    fn spawn(profile: RuntimeProfile) -> Self {
        let executable = Path::new(env!("CARGO_BIN_EXE_junban-plugin-host"));
        let mut child = spawn_plugin_host(executable, profile).unwrap();
        assert_eq!(
            child.process_memory_bytes(),
            RuntimeLimits::for_profile(profile).process_memory_bytes
        );
        assert_eq!(child.runtime_profile(), profile);

        let stdin = child.take_stdin().unwrap();
        let mut stdout = child.take_stdout().unwrap();
        let mut stderr = child.take_stderr().unwrap();
        let (frame_sender, frames) = mpsc::sync_channel(16);
        thread::spawn(move || {
            loop {
                match read_message(&mut stdout) {
                    Ok(Some((frame, body))) => {
                        if frame_sender
                            .send(ReaderEvent::Message(frame, body))
                            .is_err()
                        {
                            return;
                        }
                    }
                    Ok(None) => {
                        let _ = frame_sender.send(ReaderEvent::Eof);
                        return;
                    }
                    Err(error) => {
                        let _ = frame_sender.send(ReaderEvent::Error(error));
                        return;
                    }
                }
            }
        });
        let (stderr_sender, stderr_receiver) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = stderr.read_to_end(&mut bytes);
            let _ = stderr_sender.send(bytes);
        });
        let grants = permissions();
        Self {
            child,
            stdin: Some(stdin),
            frames,
            stderr: stderr_receiver,
            profile,
            permission_hash: canonical_permission_hash(&grants).unwrap(),
            next_invocation: 2,
        }
    }

    fn hello_and_load(&mut self) {
        let limits = RuntimeLimits::for_profile(self.profile);
        self.send(
            &ParentFrame::Hello {
                protocol_name: HOST_PROTOCOL_NAME.into(),
                protocol_version: HOST_PROTOCOL_VERSION,
                host_session_id: SESSION.into(),
                runtime_profile: self.profile,
                limits: limits.clone(),
            },
            &[],
        );
        assert_eq!(
            self.receive(),
            (
                ChildFrame::Hello {
                    protocol_name: HOST_PROTOCOL_NAME.into(),
                    protocol_version: HOST_PROTOCOL_VERSION,
                    host_session_id: SESSION.into(),
                    runtime_profile: self.profile,
                    limits,
                },
                Vec::new(),
            )
        );
        assert_platform_cap(&self.child);

        let component = component(self.profile);
        let grants = permissions();
        let inspection = inspect_component_for_runtime(component, self.profile, &grants).unwrap();
        let fence = fence(1);
        self.send(
            &ParentFrame::Load {
                fence: fence.clone(),
                package_sha256: "1".repeat(64),
                component_sha256: sha256(component),
                import_export_fingerprint: inspection.import_export_fingerprint.clone(),
                runtime_profile: self.profile,
                component_size: component.len() as u64,
                grants,
                permission_hash: self.permission_hash.clone(),
                limits: RuntimeLimits::for_profile(self.profile),
            },
            component,
        );
        assert_eq!(
            self.receive(),
            (
                ChildFrame::Loaded {
                    fence,
                    import_export_fingerprint: inspection.import_export_fingerprint,
                },
                Vec::new(),
            )
        );
    }

    fn prove_valid_barrier(&mut self) {
        let invocation = self.invoke(InvocationRequest::invoke_command(
            Some("process-cap-test".into()),
            body::CommandCall {
                command_id: "memory-calibration-barrier".into(),
                values: Vec::new(),
            },
        ));
        let (frame, bytes) = self.receive();
        let ChildFrame::CapabilityRequest { callback, kind, .. } = frame else {
            panic!("valid barrier did not reach its settings callback");
        };
        assert_eq!(callback.authority(), invocation);
        assert!(matches!(
            decode_host_call_request(kind, &bytes).unwrap(),
            HostCallRequest::GetSettings(())
        ));
        self.send_typed(
            HostCallReply::GetSettings(body::WitResult::Ok(Vec::new()))
                .into_parent_message(callback)
                .unwrap(),
        );
        assert!(matches!(
            decode_outcome(self.receive()),
            InvocationOutcome::InvokeCommand(body::WitResult::Ok(_))
        ));
    }

    fn start_hostile_lift(&mut self) {
        let request = match self.profile {
            RuntimeProfile::Rust => InvocationRequest::invoke_command(
                Some("process-cap-test".into()),
                body::CommandCall {
                    command_id: "canonical-lift-host-call".into(),
                    values: Vec::new(),
                },
            ),
            RuntimeProfile::Typescript => InvocationRequest::invoke_command(
                Some("process-cap-test".into()),
                body::CommandCall {
                    command_id: "canonical-lift-high-cardinality".into(),
                    values: Vec::new(),
                },
            ),
        };
        self.invoke(request);
    }

    fn prove_normal_invocation(&mut self) {
        self.invoke(InvocationRequest::call_service(
            Some("process-cap-test".into()),
            body::ServiceCall {
                plugin_id: "dependency".into(),
                service_id: "state".into(),
                values: Vec::new(),
            },
        ));
        assert!(matches!(
            decode_outcome(self.receive()),
            InvocationOutcome::CallService(body::WitResult::Ok(_))
        ));
    }

    fn invoke(&mut self, request: InvocationRequest) -> AuthorityFence {
        let fence = fence(self.next_invocation);
        self.next_invocation += 1;
        self.send_typed(
            request
                .into_parent_message(fence.clone(), self.permission_hash.clone())
                .unwrap(),
        );
        fence
    }

    fn send_typed(&mut self, message: TypedParentMessage) {
        let (frame, body) = message.into_parts();
        self.send(&frame, &body);
    }

    fn send(&mut self, frame: &ParentFrame, body: &[u8]) {
        let stdin = self.stdin.as_mut().expect("host input remains open");
        stdin
            .write_all(&encode_parent_frame(frame).unwrap())
            .unwrap();
        stdin.write_all(body).unwrap();
        stdin.flush().unwrap();
    }

    fn receive(&self) -> (ChildFrame, Vec<u8>) {
        match self.frames.recv_timeout(FRAME_TIMEOUT).unwrap() {
            ReaderEvent::Message(frame, body) => (frame, body),
            ReaderEvent::Eof => panic!("host exited before the expected frame"),
            ReaderEvent::Error(error) => panic!("host protocol output failed: {error}"),
        }
    }

    fn shutdown(mut self) {
        self.send(
            &ParentFrame::Shutdown {
                host_session_id: SESSION.into(),
            },
            &[],
        );
        assert!(matches!(
            self.receive().0,
            ChildFrame::ShutdownComplete { .. }
        ));
        self.stdin.take();
        assert!(self.child.reap().unwrap().success());
        assert!(
            self.stderr
                .recv_timeout(PROCESS_TIMEOUT)
                .unwrap()
                .is_empty()
        );
    }

    fn expect_hostile_exit(mut self) {
        let pid = self.child.id();
        let deadline = Instant::now() + PROCESS_TIMEOUT;
        let status = loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                break status;
            }
            if let Ok(event) = self.frames.try_recv() {
                panic!("hostile lift returned protocol output instead of terminating: {}", reader_event_name(&event));
            }
            if Instant::now() >= deadline {
                let observed = self.child.kill();
                let _ = self.child.reap();
                panic!("hostile lift did not terminate at the process cap: {observed:?}");
            }
            thread::sleep(Duration::from_millis(10));
        };
        self.stdin.take();
        assert!(
            !status.success(),
            "hostile lift unexpectedly exited cleanly"
        );
        assert_eq!(self.child.reap().unwrap(), status);
        assert_eq!(self.child.try_wait().unwrap(), Some(status));
        let stderr = self.stderr.recv_timeout(PROCESS_TIMEOUT).unwrap();
        assert!(stderr.len() <= 512, "allocator diagnostic was not bounded");
        assert!(
            !stderr
                .windows(18)
                .any(|bytes| bytes == b"process-cap-secret")
        );
        assert_no_orphan(pid);
    }
}

fn reader_event_name(event: &ReaderEvent) -> &'static str {
    match event {
        ReaderEvent::Message(ChildFrame::Failed { .. }, _) => "failed frame",
        ReaderEvent::Message(ChildFrame::CapabilityRequest { .. }, _) => "capability request",
        ReaderEvent::Message(_, _) => "other frame",
        ReaderEvent::Eof => "EOF",
        ReaderEvent::Error(_) => "protocol error",
    }
}

fn read_message(reader: &mut impl Read) -> Result<Option<(ChildFrame, Vec<u8>)>, String> {
    let mut prefix = [0_u8; 4];
    let mut filled = 0;
    while filled < prefix.len() {
        match reader.read(&mut prefix[filled..]) {
            Ok(0) if filled == 0 => return Ok(None),
            Ok(0) => return Err("truncated frame prefix".into()),
            Ok(read) => filled += read,
            Err(error) => return Err(error.to_string()),
        }
    }
    let header_len = u32::from_be_bytes(prefix) as usize;
    if !(1..=HOST_FRAME_BYTES_MAX).contains(&header_len) {
        return Err("invalid frame length".into());
    }
    let mut encoded = vec![0; 4 + header_len];
    encoded[..4].copy_from_slice(&prefix);
    reader
        .read_exact(&mut encoded[4..])
        .map_err(|error| error.to_string())?;
    let frame = decode_child_frame(&encoded).map_err(|error| error.to_string())?;
    let mut body = vec![0; child_body_len(&frame).map_err(|error| error.to_string())?];
    reader
        .read_exact(&mut body)
        .map_err(|error| error.to_string())?;
    validate_child_body(&frame, &body).map_err(|error| error.to_string())?;
    Ok(Some((frame, body)))
}

fn decode_outcome(message: (ChildFrame, Vec<u8>)) -> InvocationOutcome {
    let ChildFrame::Outcome { kind, .. } = message.0 else {
        panic!("expected invocation outcome, got {:?}", message.0);
    };
    decode_invocation_outcome(kind, &message.1).unwrap()
}

fn permissions() -> Vec<Permission> {
    [
        Capability::Logging,
        Capability::Settings,
        Capability::Storage,
        Capability::TasksRead,
    ]
    .into_iter()
    .map(|capability| Permission {
        capability,
        scope: PermissionScope::Unscoped(UnscopedPermission {}),
    })
    .collect()
}

fn fence(invocation: u64) -> AuthorityFence {
    AuthorityFence {
        plugin_id: "process-cap-plugin".into(),
        package_generation: 7,
        activation_epoch: 9,
        host_session_id: SESSION.into(),
        invocation_id: format!("00000000-0000-4000-8000-{invocation:012x}"),
    }
}

fn component(profile: RuntimeProfile) -> &'static [u8] {
    match profile {
        RuntimeProfile::Rust => RUST_COMPONENT,
        RuntimeProfile::Typescript => TYPESCRIPT_COMPONENT,
    }
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[cfg(target_os = "linux")]
fn assert_platform_cap(child: &PluginHostChild) {
    let limits = std::fs::read_to_string(format!("/proc/{}/limits", child.id())).unwrap();
    let line = limits
        .lines()
        .find(|line| line.starts_with("Max address space"))
        .expect("/proc limits must expose RLIMIT_AS");
    let fields: Vec<_> = line.split_whitespace().collect();
    assert_eq!(fields[3], child.process_memory_bytes().to_string());
    assert_eq!(fields[4], child.process_memory_bytes().to_string());
    assert_eq!(fields[5], "bytes");
}

#[cfg(target_os = "macos")]
fn assert_platform_cap(_child: &PluginHostChild) {
    // The child's Hello is emitted only after exact setrlimit/getrlimit readback.
}

#[cfg(windows)]
fn assert_platform_cap(child: &PluginHostChild) {
    let limits = child.windows_job_limits().unwrap();
    assert_eq!(limits.process_memory_bytes, child.process_memory_bytes());
    assert_eq!(limits.job_memory_bytes, child.process_memory_bytes());
    assert_eq!(limits.active_process_limit, 1);
    assert_ne!(limits.limit_flags, 0);
}

#[cfg(target_os = "linux")]
fn assert_no_orphan(pid: u32) {
    assert!(!Path::new(&format!("/proc/{pid}")).exists());
}

#[cfg(target_os = "macos")]
fn assert_no_orphan(pid: u32) {
    let output = std::process::Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "pid="])
        .output()
        .unwrap();
    assert!(output.stdout.iter().all(u8::is_ascii_whitespace));
}

#[cfg(windows)]
fn assert_no_orphan(_pid: u32) {
    // Exact cached wait/reap above is authoritative for the retained process handle.
}

#[cfg(not(target_os = "macos"))]
#[cfg_attr(debug_assertions, ignore = "process caps use optimized-build authority")]
#[test]
fn capped_rust_host_survives_valid_barrier_and_hostile_lift_is_process_bounded() {
    run_profile(RuntimeProfile::Rust);
}

#[cfg(not(target_os = "macos"))]
#[cfg_attr(debug_assertions, ignore = "process caps use optimized-build authority")]
#[test]
fn capped_typescript_host_survives_valid_barrier_and_hostile_lift_is_process_bounded() {
    run_profile(RuntimeProfile::Typescript);
}

#[cfg(target_os = "macos")]
#[test]
fn macos_cap_lookup_and_spawn_fail_closed() {
    for profile in [RuntimeProfile::Rust, RuntimeProfile::Typescript] {
        assert_eq!(RuntimeLimits::for_profile(profile).process_memory_bytes, 0);
        let error = spawn_plugin_host(Path::new(env!("CARGO_BIN_EXE_junban-plugin-host")), profile)
            .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::Unsupported);
    }
}

#[cfg(not(target_os = "macos"))]
fn run_profile(profile: RuntimeProfile) {
    let mut hostile = CappedHost::spawn(profile);
    hostile.hello_and_load();
    hostile.prove_valid_barrier();
    hostile.start_hostile_lift();
    hostile.expect_hostile_exit();

    // The parent remains alive and replacement means a fresh capped process,
    // never an in-process Store claim after process OOM.
    let mut replacement = CappedHost::spawn(profile);
    replacement.hello_and_load();
    replacement.prove_normal_invocation();
    replacement.shutdown();
}

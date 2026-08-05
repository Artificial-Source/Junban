#![forbid(unsafe_code)]

use std::{ffi::OsString, io, process::ExitCode};

use junban_plugin_sdk::{PluginHostBootstrap, parse_plugin_host_bootstrap_args};

const BOOTSTRAP_FAILURE: &str = "junban-plugin-host: secure bootstrap failed";
const BOOTSTRAP_FAILURE_EXIT: u8 = 78;

fn main() -> ExitCode {
    let arguments: Vec<OsString> = std::env::args_os().skip(1).collect();
    let bootstrap = match secure_bootstrap(&arguments) {
        Ok(bootstrap) => bootstrap,
        Err(()) => {
            eprintln!("{BOOTSTRAP_FAILURE}");
            return ExitCode::from(BOOTSTRAP_FAILURE_EXIT);
        }
    };

    let mut stdout = io::stdout();
    let result = junban_plugin_host::run_child(
        &mut io::stdin().lock(),
        &mut stdout,
        bootstrap.runtime_profile,
    );
    if let Err(error) = result {
        eprintln!("junban-plugin-host: {error}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn secure_bootstrap(arguments: &[OsString]) -> Result<PluginHostBootstrap, ()> {
    let bootstrap = parse_plugin_host_bootstrap_args(arguments).map_err(|_| ())?;
    install_process_memory_limit(bootstrap.process_memory_bytes)?;
    Ok(bootstrap)
}

#[cfg(unix)]
fn install_process_memory_limit(expected: u64) -> Result<(), ()> {
    let (_, existing_hard) = rlimit::Resource::AS.get().map_err(|_| ())?;
    if existing_hard != rlimit::INFINITY && existing_hard < expected {
        return Err(());
    }
    rlimit::Resource::AS
        .set(expected, expected)
        .map_err(|_| ())?;
    let installed = rlimit::Resource::AS.get().map_err(|_| ())?;
    if installed != (expected, expected) {
        return Err(());
    }
    Ok(())
}

#[cfg(windows)]
fn install_process_memory_limit(_expected: u64) -> Result<(), ()> {
    // The parent installs and verifies the private Job Object limits before
    // this suspended process is resumed. The exact cap is still authenticated
    // by the bootstrap arguments and Hello identity.
    Ok(())
}

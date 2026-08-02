//! `junban` binary — Wave 0 exposes `status` only.

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use junban_cli::{
    CliError, OutputMode, Session, TargetOptions, collect_status, emit_status, output,
};

#[derive(Debug, Parser)]
#[command(
    name = "junban",
    version,
    about = "Junban command-line client",
    disable_help_subcommand = true
)]
struct Args {
    /// Emit exactly one JSON value on stdout for success or failure.
    #[arg(long, global = true)]
    json: bool,
    /// Private profile directory (defaults to the same path as junban-server).
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,
    /// Explicit server base URL. Requires a credential file; never uses the operator token.
    #[arg(long, global = true)]
    server: Option<String>,
    /// Private credential file for explicit --server targets (or JUNBAN_CREDENTIAL_FILE).
    #[arg(long, global = true)]
    credential_file: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Show owner connectivity status.
    Status,
}

#[tokio::main]
async fn main() -> ExitCode {
    let args = Args::parse();
    let mode = if args.json {
        OutputMode::Json
    } else {
        OutputMode::Human
    };
    let code = run(mode, args).await;
    ExitCode::from(u8::try_from(code).unwrap_or(1))
}

async fn run(mode: OutputMode, args: Args) -> i32 {
    let result = async {
        let options = TargetOptions::with_defaults(
            args.data_dir.clone(),
            args.server.clone(),
            args.credential_file.clone(),
        );
        let profile_dir = options.profile_dir.clone();
        let session = Session::connect(options).await?;
        let report = match args.command {
            Command::Status => collect_status(&session, &profile_dir).await,
        };
        session.shutdown().await;
        let report = report?;
        emit_status(mode, &report)?;
        Ok::<(), CliError>(())
    }
    .await;

    match (mode, result) {
        (_, Ok(())) => junban_cli::error::EXIT_SUCCESS,
        (OutputMode::Json, Err(error)) => {
            if let Err(write_error) = output::write_json_error(&error) {
                output::write_stderr(&write_error.to_string());
                output::write_stderr(&error.to_string());
                return write_error.exit_code();
            }
            error.exit_code()
        }
        (OutputMode::Human, Err(error)) => {
            output::write_stderr(&error.to_string());
            error.exit_code()
        }
    }
}

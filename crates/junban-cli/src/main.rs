//! `junban` binary — Wave 1 adds operator credential management beside `status`.

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use junban_cli::auth::{
    create_credential, emit_create, emit_list, emit_revoke, list_credentials, parse_expires_at,
    parse_scope, revoke_credential,
};
use junban_cli::{
    CliError, OutputMode, TargetOptions, collect_status, emit_status, output, session::with_session,
};
use junban_server::AutomationScope;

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
    /// Manage scoped automation credentials (operator only).
    Auth {
        #[command(subcommand)]
        action: AuthCommand,
    },
}

#[derive(Debug, Subcommand)]
enum AuthCommand {
    /// Create an automation credential and write its one-time token to a private file.
    Create {
        /// Human label for the credential.
        #[arg(long = "name")]
        name: String,
        /// Required scope (repeatable): read, write, or data.
        #[arg(long = "scope", value_parser = parse_scope)]
        scopes: Vec<AutomationScope>,
        /// Private path that receives the one-time token. Never overwrites an existing path.
        #[arg(long = "write-token")]
        write_token: PathBuf,
        /// Optional expiry instant (RFC 3339).
        #[arg(long = "expires-at", value_parser = parse_expires_at)]
        expires_at: Option<jiff::Timestamp>,
    },
    /// List automation credentials (metadata only).
    List,
    /// Revoke an automation credential by id (idempotent).
    Revoke {
        /// Credential UUID.
        id: String,
    },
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
        match args.command {
            Command::Status => {
                let report = with_session(options, async |session| {
                    collect_status(session, &profile_dir).await
                })
                .await?;
                emit_status(mode, &report)?;
            }
            Command::Auth { action } => match action {
                AuthCommand::Create {
                    name,
                    scopes,
                    write_token,
                    expires_at,
                } => {
                    let report = with_session(options, async move |session| {
                        create_credential(session, &name, &scopes, &write_token, expires_at).await
                    })
                    .await?;
                    emit_create(mode, &report)?;
                }
                AuthCommand::List => {
                    let credentials =
                        with_session(options, async |session| list_credentials(session).await)
                            .await?;
                    emit_list(mode, &credentials)?;
                }
                AuthCommand::Revoke { id } => {
                    with_session(options, async |session| {
                        revoke_credential(session, &id).await
                    })
                    .await?;
                    emit_revoke(mode, &id)?;
                }
            },
        }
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

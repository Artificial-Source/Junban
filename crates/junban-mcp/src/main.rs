//! `junban-mcp` binary — persistent stdio MCP server.

use std::path::PathBuf;
use std::process::ExitCode;

use clap::Parser;
use junban_cli::TargetOptions;
use junban_cli::executor::ExportDirectory;
use junban_mcp::serve_stdio;

#[derive(Debug, Parser)]
#[command(
    name = "junban-mcp",
    version,
    about = "Junban MCP stdio server",
    after_help = "Assistant connection (use the running server's address and a separately issued read-only file):\n  junban-mcp --server http://127.0.0.1:4219 --credential-file /absolute/private/assistant.token\n\nThe assistant cannot change the workspace unless you add --allow-writes."
)]
struct Args {
    /// Local operator profile, not a scoped assistant connection (defaults to the server profile).
    #[arg(long)]
    data_dir: Option<PathBuf>,
    /// Connect to this URL using the bearer in the supplied credential file. Use HTTPS off loopback.
    #[arg(long)]
    server: Option<String>,
    /// Bearer file for --server (or JUNBAN_CREDENTIAL_FILE). Give assistants a scoped file, never the profile's access-token.
    #[arg(long)]
    credential_file: Option<PathBuf>,
    /// Existing, dedicated owner-private directory for MCP exports and backups.
    /// Without this option the MCP download tools are disabled.
    #[arg(long)]
    export_dir: Option<PathBuf>,
    /// Offer the tools that create, edit and delete. Without this option the assistant
    /// cannot change the workspace, whatever the credential allows.
    #[arg(long)]
    allow_writes: bool,
}

// Single-threaded runtime: MCP stdio handling is session-serialized, and the
// multi-thread allocator retained large freed schema arenas after tools/list.
// Server/CLI binaries keep their existing runtime flavor.
#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    // Diagnostics only on stderr — stdout is reserved for MCP frames.
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_target(false)
        .compact()
        .init();

    let args = Args::parse();
    let options = TargetOptions::with_defaults(args.data_dir, args.server, args.credential_file);
    let directory = match args
        .export_dir
        .as_deref()
        .map(ExportDirectory::open)
        .transpose()
    {
        Ok(directory) => directory,
        Err(error) => {
            eprintln!("junban-mcp error: {error}");
            return ExitCode::FAILURE;
        }
    };
    match serve_stdio(options, directory, args.allow_writes).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("junban-mcp error: {error}");
            ExitCode::FAILURE
        }
    }
}

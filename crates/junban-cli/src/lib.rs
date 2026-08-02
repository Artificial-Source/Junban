//! Junban native CLI library: discovery, session, and command foundations.
//!
//! `junban-mcp` depends on this crate deliberately. No generic shared client crate.

pub mod auth;
pub mod discovery;
pub mod error;
pub mod output;
pub mod session;
pub mod status;

pub use discovery::TargetOptions;
pub use error::CliError;
pub use output::OutputMode;
pub use session::{Session, SessionMode};
pub use status::{StatusReport, collect_status, emit_status};

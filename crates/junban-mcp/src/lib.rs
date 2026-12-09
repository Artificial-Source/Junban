//! Junban MCP library — persistent stdio adapter over `junban-cli` session foundations.

mod confirmation;
pub mod prompts;
pub mod resources;
pub mod server;
#[cfg(test)]
#[path = "../../../tests/support/temp_dir.rs"]
mod temp_dir;
pub mod tools;

pub use server::{JunbanMcpServer, PrincipalDiscoveryHold, serve_stdio};

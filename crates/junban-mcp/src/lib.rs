//! Junban MCP library — persistent stdio adapter over `junban-cli` session foundations.

pub mod server;

pub use server::{JunbanMcpServer, STATUS_RESOURCE_URI, STATUS_TOOL_NAME, serve_stdio};

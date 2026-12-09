//! Desktop entry point. The shell hosts the Rust owner in-process rather than
//! starting a separate backend executable.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod shell;
fn main() {
    shell::run();
}

#!/usr/bin/env bash
# Build a disposable guest with the published Rust starter lock; the server test signs,
# installs, grants and invokes the exact bytes on a new temporary profile.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../../.." && pwd)
cd "$root"
guest=$(mktemp -d)
trap 'rm -rf "$guest"' EXIT
mkdir "$guest/src" "$guest/wit"
cp plugins/templates/rust/{Cargo.toml,Cargo.lock} "$guest/"
cp crates/junban-plugin-sdk/wit/{plugin,history}.wit "$guest/wit/"
cp crates/junban-plugin-host/tests/completions/guest.rs "$guest/src/lib.rs"
cargo +1.93.0 build --locked --release --target wasm32-wasip2 --target-dir "$guest/target" --manifest-path "$guest/Cargo.toml"
export JUNBAN_COMPLETION_PROBE_WASM="$guest/target/wasm32-wasip2/release/junban_starter_panel.wasm"
cargo build --locked -p junban-plugin-host --target-dir "${CARGO_TARGET_DIR:-target}"
export JUNBAN_SLICE2E_HOST=$(realpath "${CARGO_TARGET_DIR:-target}/debug/junban-plugin-host")
TZ=America/New_York cargo test --locked -p junban-server --lib signed_completion_panel_renders -- --ignored

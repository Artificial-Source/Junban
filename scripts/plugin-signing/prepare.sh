#!/usr/bin/env bash
# Run from the archived public candidate, under guard-preparation.py. No keys.
set -euo pipefail
[[ $(node -p process.versions.node) = "$(cat .node-version)" ]] || { echo 'Use the frontend Node version from .node-version.' >&2; exit 1; }
(
    export PATH="${JUNBAN_REFERENCE_JS_PATH:?Set the pinned TypeScript guest search path}"
    cd plugins/reference/import-typescript
    [[ $(node -p process.versions.node) = "$(node -p "require('./package.json').engines.node")" &&
       $(npm --version) = "$(node -p "require('./package.json').engines.npm")" ]]
) || { echo 'JUNBAN_REFERENCE_JS_PATH must select the Node and npm versions in the TypeScript reference.' >&2; exit 1; }
# The matrix cleans release output: never point it at shared build directories.
for manifest in Cargo.toml plugins/reference/{automation-rust,pomodoro-rust}/Cargo.toml; do
    actual=$(cargo metadata --frozen --no-deps --format-version 1 --manifest-path "$manifest" | python3 -c 'import json,sys; print(json.load(sys.stdin)["target_directory"])')
    [[ $actual = "$(realpath -m "$(dirname "$manifest")/target")" ]] || { echo 'Unset shared Cargo target directories.' >&2; exit 1; }
done
pnpm install --offline --frozen-lockfile
pnpm build
(
    export PATH="$JUNBAN_REFERENCE_JS_PATH"
    cd plugins/reference/import-typescript
    npm ci --offline
    npm run check
)
rustup target list --installed --toolchain 1.93.0 | grep -Fx wasm32-wasip2 >/dev/null || { echo 'Install the pinned Rust guest toolchain and target first.' >&2; exit 1; }
for plugin in automation pomodoro; do
    dir=plugins/reference/$plugin-rust
    args=(+1.93.0 build --manifest-path "$dir/Cargo.toml" --frozen --release --target wasm32-wasip2)
    cargo "${args[@]}"
    cargo "${args[@]}" --target-dir "independent/$plugin"
    file=wasm32-wasip2/release/junban_reference_$plugin.wasm
    cmp "$dir/target/$file" "independent/$plugin/$file"
done
python3 scripts/plugin-signing/public.py retain
cargo build --frozen --release -p junban-plugin-sdk --features artifact-cli --bin junban-plugin-artifact
tool=target/release/junban-plugin-artifact
registry=plugins/registry
include=crates/junban-server/src/bundled_registry_include.rs
sha256sum "$tool"
"$tool" registry include-table --root-public-key "$registry/root-public-key.bin" --publisher-public-key "$registry/publisher-public-key.bin" --index "$registry/index.jri" --packages "$registry/sha256" --output "$include" --check
for source in plugins/reference/*/plugin-source.json; do "$tool" source-manifest check "$source"; done

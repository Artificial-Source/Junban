#!/usr/bin/env bash
# Owner-operated on canonical Linux x86_64. No secret is ever a shell value.
set +x +v
set -euo pipefail
umask 077
ulimit -c 0
mode=${1:-}
[[ $# = 1 && ($mode = rotate || $mode = resign) ]] || { echo 'Use rotate.sh or resign.sh.' >&2; exit 2; }
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$root"
private= stage= sealed=
fail() { printf '%s\n' "$*" >&2; exit 1; }
wipe() {
    [[ -n $private ]] || return 0
    local file
    for file in "$private"/{publisher.seed,root.seed,pair,verify-pair}; do
        if [[ -f $file ]]; then shred -u -- "$file" || return 1; fi
    done
    gpgconf --homedir "$private/gpg" --kill gpg-agent || return 1
    rm -rf -- "$private" || return 1
    private=
}
cleanup() {
    local rc=$?
    trap - EXIT
    trap '' HUP INT TERM
    wipe || rc=1
    if [[ -n $sealed ]]; then rm -f -- "$sealed" || rc=1; fi
    if [[ -n $stage ]]; then rm -rf -- "$stage" || rc=1; fi
    if ((rc)); then echo 'FAIL — do not publish these artifacts.' >&2; else echo PASS; fi
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
[[ $(uname -sm) = 'Linux x86_64' ]] || fail 'Use canonical Linux x86_64 for a byte-exact signing build.'
[[ -t 0 && -t 1 ]] || fail 'Run interactively in a private terminal.'
for tool in git gpg gpgconf shred rustup cargo pnpm python3 sha256sum; do command -v "$tool" >/dev/null || fail "Missing $tool"; done
clean() {
    local status
    status=$(git -C "$root" status --porcelain) || fail 'Cannot inspect the worktree.'
    [[ -z $status ]] || fail 'Use a clean worktree containing the reviewed inputs.'
}
[[ $(node -p process.versions.node) = "$(cat .node-version)" ]] || fail 'Use the frontend Node version from .node-version.'
(
    export PATH="${JUNBAN_REFERENCE_JS_PATH:?Set the pinned TypeScript guest search path}"
    cd plugins/reference/import-typescript
    [[ $(node -p process.versions.node) = "$(node -p "require('./package.json').engines.node")" &&
       $(npm --version) = "$(node -p "require('./package.json').engines.npm")" ]]
) || fail 'JUNBAN_REFERENCE_JS_PATH must select the Node and npm versions in the TypeScript reference.'
clean
candidate=$(git rev-parse HEAD)
backup=${JUNBAN_PLUGIN_KEY_ARCHIVE:-$HOME/junban-plugin-signing-keys.gpg}
[[ $backup = /* && ! -L $backup ]] || fail 'Specify an absolute, non-symlink encrypted archive path.'
parent=$(cd -- "$(dirname -- "$backup")" && pwd -P)
backup=$parent/$(basename -- "$backup")
if git -C "$parent" rev-parse --git-dir >/dev/null 2>&1; then fail 'Keep the encrypted archive outside Git.'; fi
if [[ $mode = rotate ]]; then
    [[ ! -e $backup ]] || fail 'Rotation never overwrites an existing encrypted archive.'
else
    [[ -f $backup ]] || fail 'The owner-held encrypted key archive is required.'
fi
# Keep every public build, dependency script and verifier away from plaintext.
# Archive only the reviewed commit; publish nothing until the full matrix succeeds.
mkdir -p .cache
stage=$(mktemp -d "$root/.cache/plugin-ceremony.XXXXXXXX")
git archive "$candidate" | tar -x -C "$stage"
cd "$stage"
mkdir signed signed/sha256
public=scripts/plugin-signing/public.py
registry=plugins/registry
include=crates/junban-server/src/bundled_registry_include.rs
# Matrix calls cargo clean --release: it must never point at shared build output.
for manifest in Cargo.toml plugins/reference/{automation-rust,pomodoro-rust}/Cargo.toml; do
    actual=$(cargo metadata --no-deps --format-version 1 --manifest-path "$manifest" | python3 -c 'import json,sys; print(json.load(sys.stdin)["target_directory"])')
    [[ $actual = "$(realpath -m "$(dirname "$manifest")/target")" ]] || fail 'Unset shared Cargo target directories.'
done
pnpm install --frozen-lockfile
rustup toolchain install 1.93.0 --profile minimal --target wasm32-wasip2
for plugin in automation pomodoro; do
    cargo +1.93.0 build --manifest-path "plugins/reference/$plugin-rust/Cargo.toml" --locked --release --target wasm32-wasip2
done
python3 "$public" retain
# TypeScript's fresh component is structurally checked by the matrix, not retained:
# signing preserves the reviewed component and its provenance, not nondeterministic bytes.
cargo build --locked --release -p junban-plugin-sdk --features artifact-cli --bin junban-plugin-artifact
tool=target/release/junban-plugin-artifact
printf 'Reviewed commit: %s\n' "$candidate"
sha256sum "$tool"
"$tool" registry include-table --root-public-key "$registry/root-public-key.bin" --publisher-public-key "$registry/publisher-public-key.bin" --index "$registry/index.jri" --packages "$registry/sha256" --output "$include" --check
for source in plugins/reference/*/plugin-source.json; do "$tool" source-manifest check "$source"; done
base=
for dir in /dev/shm "${XDG_RUNTIME_DIR:-}"; do
    if [[ -d $dir && -w $dir && $(stat -f -c %T -- "$dir") = tmpfs ]]; then base=$dir; break; fi
done
if [[ -z $base ]]; then
    [[ $mode = rotate ]] || fail 'Re-signing requires private tmpfs for decrypted keys.'
    printf 'No tmpfs. Is HOME on a private encrypted volume without plaintext snapshots or backups? [yes/no] ' >/dev/tty
    read -r answer </dev/tty
    [[ $answer = yes ]] || fail 'No suitable private storage.'
    base=$HOME
fi
private=$(mktemp -d "$base/junban-plugin-seeds.XXXXXXXX")
mkdir -m 700 "$private/gpg"
# Loopback prompts in this terminal; no GUI, secrets in argv/environment, or agent passphrase cache.
gpg_cmd=(gpg --no-options --homedir "$private/gpg" --no-symkey-cache --pinentry-mode loopback)
if [[ $mode = rotate ]]; then
    head -c 32 /dev/urandom >"$private/publisher.seed"
    head -c 32 /dev/urandom >"$private/root.seed"
    cat "$private/publisher.seed" "$private/root.seed" >"$private/pair"
    sealed=$(mktemp "$parent/.junban-sealed.XXXXXXXX")
    "${gpg_cmd[@]}" --cipher-algo AES256 --set-filename '' --symmetric --output - "$private/pair" >"$sealed"
    "${gpg_cmd[@]}" --max-output 64 --decrypt --output "$private/verify-pair" "$sealed"
    cmp -s "$private/pair" "$private/verify-pair" || fail 'Encrypted archive did not round-trip.'
else
    "${gpg_cmd[@]}" --max-output 64 --decrypt --output "$private/pair" "$backup"
    [[ $(stat -c %s "$private/pair") = 64 ]] || fail 'Wrong archive format.'
    head -c 32 "$private/pair" >"$private/publisher.seed"
    tail -c 32 "$private/pair" >"$private/root.seed"
fi
for role in publisher root; do
    "$tool" key public --key-file "$private/$role.seed" --output "signed/$role-public-key.bin"
    if [[ $mode = resign ]]; then
        cmp -s "signed/$role-public-key.bin" "$registry/$role-public-key.bin" || fail 'Archive does not match the current trust anchors.'
    fi
done
for name in automation import-typescript pomodoro; do
    dir=plugins/reference/$name-rust
    if [[ $name = import-typescript ]]; then dir=plugins/reference/import-typescript; fi
    args=(--source "$dir/plugin-source.json" --component "$dir/artifacts/$name.wasm")
    "$tool" package sign "${args[@]}" --key-file "$private/publisher.seed" --output signed/package.jbp
    "$tool" package verify "${args[@]}" --package signed/package.jbp
    hash=$(sha256sum signed/package.jbp)
    mv signed/package.jbp "signed/sha256/${hash%% *}.jbp"
done
"$tool" index sign --packages signed/sha256 --metadata "$registry/registry-source.json" --publisher-public-key signed/publisher-public-key.bin --key-file "$private/root.seed" --root-public-key-output signed/index-root.bin --output signed/index.jri
cmp -s signed/index-root.bin signed/root-public-key.bin || fail 'Unexpected index root.'
wipe
"$tool" registry include-table --packages signed/sha256 --index signed/index.jri --root-public-key signed/root-public-key.bin --publisher-public-key signed/publisher-public-key.bin --output signed/include.rs
python3 "$public" refresh signed
python3 scripts/check-phase7-plugin-artifacts.py --tool "$tool"
python3 scripts/check-phase7-reference-matrix.py
clean
[[ $(git -C "$root" rev-parse HEAD) = "$candidate" ]] || fail 'Candidate changed during verification.'
if [[ $mode = rotate ]]; then
    ln -T -- "$sealed" "$backup"  # Publish ciphertext without replacing anything.
    printf 'Encrypted backup (SHA-256 and path):\n'; sha256sum "$backup"
    echo 'Save the passphrase in your password manager. Keep two encrypted copies: e.g. a password-manager attachment and an offline external drive.'
fi
python3 "$public" publish "$root"

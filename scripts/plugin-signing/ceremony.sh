#!/usr/bin/env bash
# Owner-operated on canonical Linux x86_64. No secret is ever a shell value.
set +x +v
set -euo pipefail
umask 077
ulimit -c 0
mode=${1:-}
fail() { printf 'FAIL — %s\n' "$*" >&2; exit 1; }
[[ $mode = rotate || $mode = resign ]] || fail 'Use rotate.sh or resign.sh.'
[[ $(uname -sm) = 'Linux x86_64' && -t 0 && -t 1 ]] || fail 'Use a private terminal on canonical Linux x86_64.'
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$root"
base=/dev/shm
[[ -d $base && -w $base && $(stat -f -c %T -- "$base") = tmpfs ]] || fail 'Signing requires tmpfs at /dev/shm. There is no disk fallback.'
# Serialize owners across worktrees; dependencies and GnuPG must not inherit the lock.
lock=$base/junban-plugin-signing-lock-$UID
mkdir -p -m 700 -- "$lock"
[[ -d $lock && -O $lock && ! -L $lock && $(stat -c %a -- "$lock") = 700 ]] || fail 'Unsafe signing lock directory.'
if [[ $# = 1 ]]; then
    exec 9<"$lock"
    flock -n 9 || fail 'Another signing ceremony is running.'
    # The foreground group interrupts the worker too. Keep the lock and wait
    # for its EXIT cleanup instead of returning the terminal to the owner early.
    trap ':' HUP INT TERM
    "$root/scripts/plugin-signing/ceremony.sh" "$mode" locked 9<&-
    exit
fi
[[ $# = 2 && $2 = locked ]] || fail 'Use rotate.sh or resign.sh.'
private= stage= sealed= publishing=false
cleanup() {
    local rc=$?
    trap - EXIT
    trap '' HUP INT TERM
    if [[ -n $private ]]; then rm -rf --one-file-system -- "$private" || rc=1; fi
    if [[ -n $sealed ]]; then rm -f -- "$sealed" || rc=1; fi
    if [[ $publishing = true && $rc != 0 ]]; then
        echo 'Publication failed. Do not commit or rerun rotation. Keep the encrypted archive. Recover only from this verified public stage:' >&2
        printf 'cd %q && test "$(git -C %q rev-parse HEAD)" = %q && python3 scripts/check-phase7-plugin-artifacts.py --tool target/release/junban-plugin-artifact && python3 scripts/plugin-signing/public.py publish %q && python3 scripts/plugin-signing/public.py compare %q && python3 %q --tool %q\n' "$stage" "$root" "$candidate" "$root" "$root" "$root/scripts/check-phase7-plugin-artifacts.py" "$stage/target/release/junban-plugin-artifact" >&2
    elif [[ -n $stage ]]; then rm -rf -- "$stage" || rc=1; fi
    if ((rc == 130)) && [[ $publishing = false ]]; then
        echo "Interrupted before publication. Retry $mode.sh from the clean checkout; do not overwrite an existing archive." >&2
    fi
    if ((rc)); then echo 'FAIL — do not publish these artifacts.' >&2; else echo PASS; fi
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
# Old versions also used XDG_RUNTIME_DIR or HOME. Remove only this owner's
# real, mode-0700 mktemp directories. Never follow a link or cross a mount.
for dir in "$base" "${XDG_RUNTIME_DIR:-}" "$HOME"; do
    [[ -n $dir && -d $dir ]] || continue
    for stale in "$dir"/junban-plugin-seeds.????????; do
        if [[ -d $stale && ! -L $stale && -O $stale && $(stat -c %a -- "$stale") = 700 ]]; then
            if mountpoint -q -- "$stale"; then fail 'Unexpected mounted signing directory. Inspect it before retrying.'; fi
            echo 'Removing a stale private signing directory.' >&2
            rm -rf --one-file-system -- "$stale"
        fi
    done
done
clean() {
    local status
    status=$(git -C "$root" status --porcelain) || fail 'Cannot inspect the worktree.'
    [[ -z $status ]] || fail 'Use a clean worktree containing the reviewed inputs.'
}
for tool in git gpg gpgconf shred rustup cargo pnpm node python3 sha256sum; do command -v "$tool" >/dev/null || fail "Missing $tool"; done
clean
candidate=$(git rev-parse HEAD)
backup=${JUNBAN_PLUGIN_KEY_ARCHIVE:-$HOME/junban-plugin-signing-keys.gpg}
[[ $backup = /* && ! -L $backup ]] || fail 'Specify an absolute, non-symlink encrypted archive path.'
parent=$(cd -- "$(dirname -- "$backup")" && pwd -P)
backup=$parent/$(basename -- "$backup")
if git -C "$parent" rev-parse --git-dir >/dev/null 2>&1; then fail 'Keep the encrypted archive outside Git.'; fi
if [[ $mode = rotate ]]; then
    [[ ! -e $backup ]] || fail 'Never overwrite an archive. See recovery in docs/plugin-signing.md.'
else
    [[ -f $backup ]] || fail 'The owner-held encrypted key archive is required.'
fi
if awk 'NR > 1 {active=1} END {exit !active}' /proc/swaps; then
    echo 'WARNING: swap is active. Plaintext tmpfs pages could reach disk. Use encrypted swap, or optionally run sudo swapoff -a yourself if safe for this host.' >&2
fi
mkdir -p .cache
stage=$(mktemp -d "$root/.cache/plugin-ceremony.XXXXXXXX")
git archive "$candidate" | tar -x -C "$stage"
cd "$stage"
mkdir signed signed/sha256
public=scripts/plugin-signing/public.py
registry=plugins/registry
include=crates/junban-server/src/bundled_registry_include.rs
unset CARGO_ENCODED_RUSTFLAGS
export RUSTFLAGS='' RUSTC_WRAPPER='' RUSTC_WORKSPACE_WRAPPER='' CARGO_NET_OFFLINE=true npm_config_offline=true
build_runner=()
if [[ -n ${JUNBAN_BUILD_RUNNER:-} ]]; then
    [[ $JUNBAN_BUILD_RUNNER = /* && -x $JUNBAN_BUILD_RUNNER ]] || fail 'Expected an executable absolute build-runner path.'
    build_runner=("$JUNBAN_BUILD_RUNNER")
fi
printf 'Reviewed commit: %s\n' "$candidate"
python3 -I scripts/plugin-signing/guard-preparation.py "${build_runner[@]}" /bin/bash scripts/plugin-signing/prepare.sh
tool=target/release/junban-plugin-artifact
printf '%s\n' 'Before continuing on a trusted signing host:' \
    '  Close AI assistants (including omp and Claude sessions), IDEs and all other terminals.' \
    '  Stop untrusted same-user processes; disable terminal recording, hibernation and memory snapshots.' \
    '  Use a password-manager-generated passphrase: at least 6 random Diceware words or 20 random characters.' \
    '  Keep the encrypted archive away from the password manager and the paper passphrase copy.' >/dev/tty
printf 'Type READY to confirm the checklist: ' >/dev/tty
read -r answer </dev/tty
[[ $answer = READY ]] || fail 'Checklist not confirmed.'
private=$(mktemp -d "$base/junban-plugin-seeds.XXXXXXXX")
if [[ $mode = rotate ]]; then sealed=$(mktemp "$parent/.junban-sealed.XXXXXXXX"); fi
env -i HOME="$HOME" TERM="${TERM:-dumb}" PATH=/usr/bin:/bin /bin/bash scripts/plugin-signing/private.sh "$mode" "$private" "$backup" "$sealed"
rm -rf --one-file-system -- "$private"
private=
"$tool" registry include-table --packages signed/sha256 --index signed/index.jri --root-public-key signed/root-public-key.bin --publisher-public-key signed/publisher-public-key.bin --output signed/include.rs
python3 "$public" refresh signed
python3 scripts/check-phase7-plugin-artifacts.py --tool "$tool"
# The final product embeds the newly signed public bytes: rebuild only after plaintext is wiped.
"${build_runner[@]}" python3 scripts/check-phase7-reference-matrix.py
clean
[[ $(git -C "$root" rev-parse HEAD) = "$candidate" ]] || fail 'Candidate changed during verification.'
if [[ $mode = rotate ]]; then
    ln -T -- "$sealed" "$backup"
fi
publishing=true
if [[ $mode = rotate ]]; then
    printf 'Encrypted backup (SHA-256 and path):\n'; sha256sum "$backup"
    echo 'Archive: one USB/external drive plus a second drive or separate personal cloud folder. Never the password manager. Passphrase: password manager plus paper stored away from the drives. If either is lost or compromised, rotate again.'
fi
printf 'Verified public stage for recovery: %s\n' "$stage"
python3 "$public" publish "$root"
python3 "$public" compare "$root"
python3 "$root/scripts/check-phase7-plugin-artifacts.py" --tool "$stage/$tool"
publishing=false

#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${BUILD:?}" "${FROZEN:?}" "${SCRATCH:?}" "${PROTOCOL:?}" "${PRIVATE_WM:?}"
[[ $(git rev-parse HEAD) == "$FROZEN" && $(cat "$BUILD/revision") == "$FROZEN" ]]
export R1_RUN=$(mktemp -d "$SCRATCH/native-${FROZEN:0:10}.XXXXXX") TMPDIR="$SCRATCH/t" PATH="$PRIVATE_WM:$PATH"
mkdir -pm700 "$TMPDIR"; printf '%s\n' "$R1_RUN" > "$SCRATCH/native-path"
sha256sum -c "$BUILD/artifacts.sha256" > "$R1_RUN/inputs.log"
export DEB=$(cat "$BUILD/deb") CLI="$PWD/target/release/junban"
prefix=$(mktemp -d "$HOME/.cache/junban-rc-install.XXXXXX"); trap 'rm -rf --one-file-system -- "$prefix"' EXIT
[[ $(stat -c %a "$prefix") == 700 ]]; bash scripts/desktop-qa/install-prefix.sh "$DEB" "$prefix/root" > "$R1_RUN/install.log" 2>&1
export BINARY="$prefix/root/usr/bin/junban-desktop"
rc=0; bash scripts/desktop-qa/x11-session.sh /usr/bin/python3 -B "$PROTOCOL/screens.py" 2>&1 | tee "$R1_RUN/native.log" || rc=${PIPESTATUS[0]}; printf '%s\n' "$rc" > "$R1_RUN/native.exit"; exit "$rc"

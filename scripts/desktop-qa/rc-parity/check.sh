#!/usr/bin/env bash
# Run through junban-heavy, with cwd at the exact checkout that owns dist, qa-web and binaries.
set -euo pipefail
umask 077
: "${BUILD:?receipt directory}" "${FROZEN:?full source SHA}" "${SCRATCH:?private scratch}" "${PRIVATE_WM:?Openbox PATH directory}" "${PLAYWRIGHT_BROWSERS_PATH:?}"
export PROTOCOL=$(cd "$(dirname "$0")" && pwd)
[[ $(git rev-parse HEAD) == "$FROZEN" && $(cat "$BUILD/revision") == "$FROZEN" ]]
export R1_RUN=$(mktemp -d "$SCRATCH/${FROZEN:0:10}.XXXXXX") TMPDIR="$SCRATCH/t" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
mkdir -pm700 "$TMPDIR"; printf '%s\n' "$R1_RUN" > "$SCRATCH/run-path"
export PATH="$PRIVATE_WM:$PATH" DEB=$(cat "$BUILD/deb") CLI="$PWD/target/release/junban"
sha256sum -c "$BUILD/artifacts.sha256" > "$R1_RUN/inputs.log"
failed=0
record() {
    local name=$1 rc=0; shift
    echo "BEGIN $name"; "$@" > "$R1_RUN/$name.log" 2>&1 || rc=$?
    echo "$rc" > "$R1_RUN/$name.exit"; echo "END $name $rc"
    if ((rc)); then failed=1; fi
}
node "$PROTOCOL/hosted.mjs" > "$R1_RUN/hosted.log" 2>&1 & host=$!
for ((i=0;i<160;i++)); do [[ -S $R1_RUN/hosted.sock ]] && break; kill -0 "$host" || break; sleep .1; done
[[ -S $R1_RUN/hosted.sock ]] || { wait "$host"; exit 1; }
close_host() { node "$PROTOCOL/hosted.mjs" send '[{"action":"quit"}]' >/dev/null; wait "$host"; }
trap close_host EXIT
record seed python3 "$PROTOCOL/start-hosted.py"
if [[ $(cat "$R1_RUN/seed.exit") == 0 ]]; then
    for name in defects provider circuit overlays hosted-extra chat; do record "$name" python3 "$PROTOCOL/$name.py"; done
fi
close_host; trap - EXIT
if [[ ! -f $R1_RUN/hosted-observations.jsonl ]] || grep -q 'INCOMPLETE:' "$R1_RUN/hosted-observations.jsonl"; then failed=1; fi
record approved bash "$PROTOCOL/visual-axe.sh"
record workflows bash "$PROTOCOL/workflows.sh"
record supplementary bash "$PROTOCOL/supplementary.sh"
# Check the actual installed keyboard transition from Install into permissions before other native rows.
record native-optional env R1_NATIVE_EXTRA=1 R1_SCREENS=enabled-timer,enabled-chat bash "$PROTOCOL/native-only.sh"
cp "$SCRATCH/native-path" "$R1_RUN/optional-path"
prefix=$(mktemp -d "$HOME/.cache/junban-rc-install.XXXXXX"); trap 'rm -rf --one-file-system -- "$prefix"' EXIT
[[ $(stat -c %a "$prefix") == 700 ]]; bash scripts/desktop-qa/install-prefix.sh "$DEB" "$prefix/root" > "$R1_RUN/install.log" 2>&1
export BINARY="$prefix/root/usr/bin/junban-desktop"
record drag bash scripts/desktop-qa/x11-session.sh /usr/bin/python3 -B "$PROTOCOL/drag.py" --checkout "$PWD" --deb "$DEB" --binary "$BINARY" --cli "$CLI" --revision "$FROZEN" --output "$R1_RUN/drag.json"
record capture env TZ=America/New_York bash scripts/desktop-qa/x11-session.sh /usr/bin/python3 -B "$PROTOCOL/capture.py" "$PWD" "$R1_RUN" --artifact "$DEB" --binary "$BINARY" --cli "$CLI" --revision "$FROZEN"
record native bash scripts/desktop-qa/x11-session.sh /usr/bin/python3 -B "$PROTOCOL/screens.py"
exit "$failed"

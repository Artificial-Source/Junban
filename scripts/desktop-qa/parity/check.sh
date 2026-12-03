#!/usr/bin/env bash
# Run through junban-heavy, with cwd at the exact checkout that owns dist, qa-web and binaries.
set -euo pipefail
umask 077
: "${BUILD:?receipt directory}" "${FROZEN:?full source SHA}" "${SCRATCH:?private scratch}" "${INSTALL_TEMPLATE:?private install mktemp template}" "${PLAYWRIGHT_BROWSERS_PATH:?}"
[[ $SCRATCH == /* && -O $SCRATCH && $(stat -c %a "$SCRATCH") == 700 && $INSTALL_TEMPLATE == /*XXXXXX ]]
export PROTOCOL=$(cd "$(dirname "$0")" && pwd)
[[ $(git rev-parse HEAD) == "$FROZEN" && $(cat "$BUILD/revision") == "$FROZEN" ]]
export R1_RUN=$(mktemp -d "$SCRATCH/${FROZEN:0:10}.XXXXXX") TMPDIR="$SCRATCH/t" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
mkdir -pm700 "$TMPDIR"; printf '%s\n' "$R1_RUN" > "$SCRATCH/run-path"
if [[ -n ${PRIVATE_WM:-} ]]; then export PATH="$PRIVATE_WM:$PATH"; fi
export DEB=$(cat "$BUILD/deb") CLI="$PWD/target/release/junban"
sha256sum -c "$BUILD/artifacts.sha256" > "$R1_RUN/inputs.log"
failed=0
record() {
    local name=$1 rc=0; shift
    echo "BEGIN $name"; "$@" > "$R1_RUN/$name.log" 2>&1 || rc=$?
    echo "$rc" > "$R1_RUN/$name.exit"; echo "END $name $rc"
    if ((rc)); then failed=1; fi
}
hosted() (
    set -e
    export R1_RUN=$1; shift
    mkdir -p -m700 "$R1_RUN"
    node "$PROTOCOL/hosted.mjs" > "$R1_RUN/hosted.log" 2>&1 & host=$!
    trap 'if [[ -S $R1_RUN/hosted.sock ]]; then node "$PROTOCOL/hosted.mjs" send '\''[{"action":"quit"}]'\'' >/dev/null; else kill "$host" 2>/dev/null || :; fi; wait "$host"' EXIT
    for ((i=0;i<160;i++)); do [[ -S $R1_RUN/hosted.sock ]] && break; kill -0 "$host" || break; sleep .1; done
    [[ -S $R1_RUN/hosted.sock ]] || exit 1
    failed=0
    record seed python3 "$PROTOCOL/start-hosted.py"
    if (( !failed )); then
        for name in "$@"; do record "$name" python3 "$PROTOCOL/$name.py"; done
    fi
    if [[ ! -s $R1_RUN/hosted-observations.jsonl ]] || grep -q 'INCOMPLETE:' "$R1_RUN/hosted-observations.jsonl"; then failed=1; fi
    exit "$failed"
)
record hosted-startup python3 "$PROTOCOL/hosted-startup.py"
record hosted hosted "$R1_RUN/web" defects provider circuit overlays hosted-extra
record hosted-optional hosted "$R1_RUN/web-optional" chat
record approved bash "$PROTOCOL/visual-axe.sh"
record workflows bash "$PROTOCOL/workflows.sh"
record restored-browser bash "$PROTOCOL/restored.sh" browser
record restored-rust bash "$PROTOCOL/restored.sh" rust
record supplementary bash "$PROTOCOL/supplementary.sh"
prefix=$(mktemp -d "$INSTALL_TEMPLATE"); trap 'rm -rf --one-file-system -- "$prefix"' EXIT
[[ $(stat -c %a "$prefix") == 700 ]]; bash scripts/desktop-qa/install-prefix.sh "$DEB" "$prefix/root" > "$R1_RUN/install.log" 2>&1
export BINARY="$prefix/root/usr/bin/junban-desktop"
# Same verified installation; separate private XDG workspaces for optional and disabled scenarios.
mkdir -m700 "$R1_RUN/optional"
display=(bash scripts/desktop-qa/x11-session.sh /usr/bin/python3 -B)
record native-optional env R1_RUN="$R1_RUN/optional" R1_NATIVE_EXTRA=1 R1_SCREENS=enabled-timer,enabled-chat "${display[@]}" "$PROTOCOL/screens.py"
record drag "${display[@]}" "$PROTOCOL/drag.py" --checkout "$PWD" --deb "$DEB" --binary "$BINARY" --cli "$CLI" --revision "$FROZEN" --output "$R1_RUN/drag.json"
record capture env TZ=America/New_York "${display[@]}" "$PROTOCOL/capture.py" "$PWD" "$R1_RUN" --artifact "$DEB" --binary "$BINARY" --cli "$CLI" --revision "$FROZEN"
record native env -u R1_SCREENS -u R1_NATIVE_EXTRA "${display[@]}" "$PROTOCOL/screens.py"
exit "$failed"

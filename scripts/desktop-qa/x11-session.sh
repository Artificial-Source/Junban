#!/usr/bin/env bash
# Run from the checkout; product HOME and cwd are always private. Nothing is
# activated or injected into the user's graphical session.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
base=$(mktemp -d)
cleanup() {
    local result=$? doc="$base/run/doc"
    # The document portal can outlive its private session bus for a moment.
    # Never descend into its exported files, nor unmount the user's real portal.
    if mountpoint -q -- "$doc"; then
        fusermount3 -uz -- "$doc" || ! mountpoint -q -- "$doc" || return 1
    fi
    rm -rf --one-file-system -- "$base" || return 1
    return "$result"
}
trap cleanup EXIT
export HOME="$base/home" XDG_RUNTIME_DIR="$base/run" XDG_CONFIG_HOME="$base/config" XDG_DATA_HOME="$base/data" XDG_CACHE_HOME="$base/cache" XDG_STATE_HOME="$base/state"
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$HOME/Downloads"
printf 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n' > "$XDG_CONFIG_HOME/user-dirs.dirs"
unset WAYLAND_DISPLAY DISPLAY AT_SPI_BUS_ADDRESS DBUS_SESSION_BUS_ADDRESS DBUS_STARTER_ADDRESS DBUS_STARTER_BUS_TYPE NO_AT_BRIDGE GTK_MODULES
export XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=OPENBOX GDK_BACKEND=x11 GDK_SCALE=1 GDK_DPI_SCALE=1 GTK_A11Y=atspi LC_ALL=C.UTF-8
export JUNBAN_QA_HOME="$HOME" PYTHONDONTWRITEBYTECODE=1
xvfb-run -a -s '-screen 0 1440x1000x24 -dpi 96 -nolisten tcp' dbus-run-session -- bash -eu -c '
    here=$1; shift
    openbox --sm-disable > "$HOME/openbox.log" 2>&1 & wm=$!
    /usr/bin/python3 "$here/tray.py" > "$HOME/tray.log" 2>&1 & tray=$!
    if command -v dunst >/dev/null; then dunst > "$HOME/dunst.log" 2>&1 & fi
    trap '\''kill "$wm" "$tray" 2>/dev/null || true'\'' EXIT
    for i in {1..100}; do
        if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id" && test -f "$HOME/tray-ready"; then break; fi
        sleep .05
    done
    xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id" && test -f "$HOME/tray-ready" || { cat "$HOME/openbox.log" "$HOME/tray.log" >&2; exit 1; }
    gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
        --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled "<true>" >/dev/null
    "$@"
' bash "$here" "$@"

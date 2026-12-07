#!/usr/bin/env bash
# Run from the checkout; product HOME and cwd are always private. Nothing is
# activated or injected into the user's graphical session.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
base=$(mktemp -d)
cleanup() {
    local result=$? failed=0 doc="$base/run/doc"
    # The document portal can outlive its private session bus for a moment.
    # Never descend into its exported files, nor unmount the user's real portal.
    if mountpoint -q -- "$doc"; then
        fusermount3 -uz -- "$doc" || ! mountpoint -q -- "$doc" || failed=1
    fi
    if (( ! failed )); then
        rm -rf --one-file-system -- "$base" || failed=1
    fi
    if (( failed )); then
        echo "Could not remove private desktop directory $base" >&2
        (( result )) || result=1
    fi
    exit "$result"
}
trap cleanup EXIT
export HOME="$base/home" XDG_RUNTIME_DIR="$base/run" XDG_CONFIG_HOME="$base/config" XDG_DATA_HOME="$base/data" XDG_CACHE_HOME="$base/cache" XDG_STATE_HOME="$base/state"
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$HOME/Downloads"
printf 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n' > "$XDG_CONFIG_HOME/user-dirs.dirs"
unset WAYLAND_DISPLAY WAYLAND_SOCKET DISPLAY AT_SPI_BUS_ADDRESS DBUS_SESSION_BUS_ADDRESS DBUS_STARTER_ADDRESS DBUS_STARTER_BUS_TYPE NO_AT_BRIDGE GTK_MODULES
export XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=OPENBOX GDK_BACKEND=x11 GDK_SCALE=1 GDK_DPI_SCALE=1 GTK_A11Y=atspi LC_ALL=C.UTF-8
export JUNBAN_QA_HOME="$HOME" PYTHONDONTWRITEBYTECODE=1
screen=${JUNBAN_QA_SCREEN:-1440x1000}
[[ $screen =~ ^[1-9][0-9]{2,3}x[1-9][0-9]{2,3}$ ]] || { echo 'Invalid private screen size' >&2; exit 2; }
/usr/bin/python3 "$here/supervise.py" --session xvfb-run -a -s "-screen 0 ${screen}x24 -dpi 96 -nolisten tcp" dbus-run-session -- bash -eu -c '
    here=$1; shift
    # The outer subreaper owns these clients and any activated bus daemons.
    # They are drained after Xvfb and the bus exit, before removing private HOME.
    openbox --sm-disable > "$HOME/openbox.log" 2>&1 &
    /usr/bin/python3 "$here/tray.py" > "$HOME/tray.log" 2>&1 &
    if command -v dunst >/dev/null; then dunst > "$HOME/dunst.log" 2>&1 & fi
    for i in {1..100}; do
        if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id" && test -f "$HOME/tray-ready"; then break; fi
        sleep .05
    done
    xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id" && test -f "$HOME/tray-ready" || { cat "$HOME/openbox.log" "$HOME/tray.log" >&2; exit 1; }
    gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
        --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled "<true>" >/dev/null
    "$@"
' bash "$here" "$@"

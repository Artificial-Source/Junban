#!/usr/bin/env bash
# Authorized physical seat, with normal display/audio backends. Private profile
# and D-Bus session; no screenshots, user-session bus or clipboard access.
set -euo pipefail
[[ ${XDG_SESSION_TYPE:-} == wayland && -n ${HYPRLAND_INSTANCE_SIGNATURE:-} ]] || { echo 'requires the authorized Hyprland Wayland seat' >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
export PIPEWIRE_RUNTIME_DIR="${PIPEWIRE_RUNTIME_DIR:-$XDG_RUNTIME_DIR}" PULSE_SERVER="${PULSE_SERVER:-unix:$XDG_RUNTIME_DIR/pulse/native}"
export JUNBAN_QA_COMPOSITOR_RUNTIME=$XDG_RUNTIME_DIR
case $WAYLAND_DISPLAY in /*) ;; *) export WAYLAND_DISPLAY="$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY";; esac
[[ -S $WAYLAND_DISPLAY ]] || exit 1
base=$(mktemp -d)
# D-Bus activated GVfs/portal helpers can finish unmounting just after the bus exits.
cleanup() {
    for _ in {1..30}; do
        rm -rf -- "$base" 2>/dev/null && return
        sleep .1
    done
    rm -rf -- "$base"
}
trap cleanup EXIT
export HOME="$base/home" XDG_RUNTIME_DIR="$base/run" XDG_CONFIG_HOME="$base/config" XDG_DATA_HOME="$base/data" XDG_CACHE_HOME="$base/cache" XDG_STATE_HOME="$base/state"
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME"
unset DISPLAY AT_SPI_BUS_ADDRESS DBUS_SESSION_BUS_ADDRESS DBUS_STARTER_ADDRESS DBUS_STARTER_BUS_TYPE NO_AT_BRIDGE GTK_MODULES GDK_SCALE GDK_DPI_SCALE
export GDK_BACKEND=wayland GTK_A11Y=atspi LC_ALL=C.UTF-8 JUNBAN_QA_HOME="$HOME" PYTHONDONTWRITEBYTECODE=1
dbus-run-session -- bash -eu -c '
    here=$1; shift
    /usr/bin/python3 "$here/tray.py" > "$HOME/tray.log" 2>&1 & tray=$!
    trap '\''kill "$tray" 2>/dev/null || true'\'' EXIT
    for i in {1..100}; do test ! -f "$HOME/tray-ready" || break; sleep .03; done
    gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled "<true>" >/dev/null
    "$@"
' bash "$here" "$@"

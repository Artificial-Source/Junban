#!/usr/bin/env bash
# Runs a command in a private Xvfb, D-Bus and AT-SPI session; never the owner's seat.
set -eu
S=/home/xn3/.cache/junban-overnight/FablePluginSurface; W=/home/xn3/.cache/junban-work/plugin-surface-spike
O=/home/xn3/.cache/junban-overnight/TrayMemory/tools/usr
mkdir -p "$S/tmp"
export JUNBAN_QA_SCREEN="${JUNBAN_QA_SCREEN:-2800x1800}" TMPDIR="$S/tmp" PATH="$O/bin:$PATH" XDG_DATA_DIRS="$O/share:/usr/local/share:/usr/share" XDG_CONFIG_DIRS="$O/../etc/xdg:/etc/xdg" LD_LIBRARY_PATH="$O/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
unset WAYLAND_DISPLAY WAYLAND_SOCKET DISPLAY AT_SPI_BUS_ADDRESS DBUS_SESSION_BUS_ADDRESS
export GDK_BACKEND=x11
exec "$W/scripts/desktop-qa/x11-session.sh" "$@"

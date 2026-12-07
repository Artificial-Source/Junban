"""External X11 wheel + optical sample driver. Counts only changed list pixels, not redraw requests."""

import ctypes as ct
import ctypes.util
import hashlib
import math
import os
import statistics
import subprocess as sp
import time

from gi.repository import Atspi, Gdk
import access


def percentile(samples, fraction):
    return sorted(samples)[math.ceil(len(samples) * fraction) - 1]


def scroll(window, root, ticks):
    # EWMH fullscreen makes the client area (not merely the virtual display) 3840×2160.
    sp.run(["wmctrl", "-ir", hex(int(window)), "-b", "add,fullscreen"], check=True)

    def size():
        g = dict(line.split("=", 1) for line in access.geometry(window).splitlines())
        return int(g["WIDTH"]), int(g["HEIGHT"])

    access.until("4K client viewport", lambda: size() == (3840, 2160))
    time.sleep(0.5)
    # Slint uses a virtualized ListView; count a page through the owner, not instantiated widgets.
    row = access.observe("Complete task: ", prefix=True, onscreen=False)
    rect = row.get_extents(Atspi.CoordType.SCREEN)
    # Record real list/section extents, not just the outer client resolution.
    ancestry = []
    node = row
    while node is not None and node.get_role_name() != "application":
        if node.get_component_iface() is not None:
            bounds = node.get_extents(Atspi.CoordType.SCREEN)
            ancestry.append(
                {
                    "role": node.get_role_name(),
                    "name": node.get_name()[:80],
                    "bounds": [bounds.x, bounds.y, bounds.width, bounds.height],
                }
            )
        node = node.get_parent()
    x = min(max(20, rect.x + rect.width + 5), 3350)
    y = 700
    access.out("xdotool", "mousemove", str(x + 20), str(y + 150))
    lib = ct.CDLL(ctypes.util.find_library("X11"))
    xt = ct.CDLL(ctypes.util.find_library("Xtst"))
    lib.XOpenDisplay.argtypes = [ct.c_char_p]
    lib.XOpenDisplay.restype = ct.c_void_p
    lib.XFlush.argtypes = [ct.c_void_p]
    lib.XCloseDisplay.argtypes = [ct.c_void_p]
    xt.XTestFakeButtonEvent.argtypes = [ct.c_void_p, ct.c_uint, ct.c_int, ct.c_ulong]
    display = lib.XOpenDisplay(None)
    if not display:
        raise RuntimeError("private X11 display missing")

    def wheel(button):
        for pressed in (1, 0):
            if not xt.XTestFakeButtonEvent(display, button, pressed, 0):
                raise RuntimeError("XTest wheel rejected")
        lib.XFlush(display)

    def image():
        region = Gdk.pixbuf_get_from_window(Gdk.get_default_root_window(), x, y, 460, 180)
        return hashlib.blake2s(region.get_pixels(), digest_size=8).digest()

    try:
        # Move off the upper boundary before reversing; same rhythm, direction and duration per arm.
        for _ in range(8):
            wheel(5)
            time.sleep(0.05)
        time.sleep(0.4)
        stamp = time.monotonic_ns
        last = image()
        before = ticks(root)
        start = stamp()
        changes = []
        polls = []
        inputs = []
        last_poll = start
        step = 0
        while (now := stamp()) - start < 5_000_000_000:
            if step < 300 and now - start >= step * 1_000_000_000 // 60:
                wheel(5 if step // 8 % 2 == 0 else 4)
                inputs.append((stamp() - start) / 1e6)
                step += 1
            latest = image()
            end = stamp()
            polls.append((end - last_poll) / 1e6)
            last_poll = end
            if latest != last:
                changes.append((end - start) / 1e6)
                last = latest
            delay = 0.002 - (stamp() - now) / 1e9
            if delay > 0:
                time.sleep(delay)
        finish = stamp()
        after = ticks(root)
    finally:
        lib.XCloseDisplay(display)
    if len(changes) < 2:
        raise RuntimeError("list did not visibly scroll")
    gaps = [b - a for a, b in zip(changes, changes[1:])]
    segments = [sum(i * 250 <= t < (i + 1) * 250 for t in changes) for i in range(20)]
    return {
        "actual_client": list(size()),
        "task_control_ancestry": ancestry,
        "sample_region": [x, y, 460, 180],
        "input_ms": inputs,
        "visible_change_ms": changes,
        "observer_gap_ms": {
            "median": statistics.median(polls),
            "p95": percentile(polls, 0.95),
            "max": max(polls),
        },
        "changes_per_250ms": segments,
        "frame_gap_ms": {
            "median": statistics.median(gaps),
            "p95": percentile(gaps, 0.95),
            "max": max(gaps),
        },
        "wall_seconds": (finish - start) / 1e9,
        "cpu_seconds": (after - before) / os.sysconf("SC_CLK_TCK"),
        "one_core_percent": 100
        * (after - before)
        / os.sysconf("SC_CLK_TCK")
        / ((finish - start) / 1e9),
    }

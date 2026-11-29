"""Drive existing updater controls through the OS accessibility tree, never IPC."""
from __future__ import annotations

import os
import platform
import subprocess
import time
from pathlib import Path

from smoke import wait_for

HERE = Path(__file__).resolve().parent


class HostedUiUnavailable(RuntimeError):
    """The runner itself did not grant accessible desktop interaction."""


class NativeUi:
    def __init__(self, scratch):
        self.system = platform.system()
        if self.system == "Darwin":
            self.driver = scratch / "native-ax"
            subprocess.run(["swiftc", "-o", self.driver, HERE / "native-ax.swift"], check=True, timeout=60)

    def query(self, pid, text, *, press=False, prefix=False):
        if self.system == "Linux":
            return linux(pid, text, press, prefix)
        flags = ("press" if press else "observe", "prefix" if prefix else "exact")
        if self.system == "Darwin":
            args = [self.driver, str(pid), text, *flags]
        else:
            args = ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-File", HERE / "native-uia.ps1"]
        env = {**os.environ, "JUNBAN_UI_PID": str(pid), "JUNBAN_UI_TEXT": text,
               "JUNBAN_UI_ACTION": flags[0], "JUNBAN_UI_MATCH": flags[1]}
        result = subprocess.run(args, capture_output=True, text=True, env=env, timeout=15)
        if result.returncode == 77:
            raise HostedUiUnavailable(result.stderr.strip() or result.stdout.strip())
        if result.returncode == 3:
            return False
        result.check_returncode()
        return True

    def observe(self, pid, text, *, prefix=False, seconds=40):
        wait_for(f"visible accessibility element {text!r} (PID {pid})",
                 lambda: self.query(pid, text, prefix=prefix), seconds)

    def click(self, pid, text, *, prefix=False, seconds=25):
        wait_for(f"working native control {text!r} (PID {pid})",
                 lambda: self.query(pid, text, press=True, prefix=prefix), seconds)

    def about(self, pid):
        self.click(pid, "Settings")
        self.click(pid, "About", prefix=True)
        self.observe(pid, "Check for updates")


def linux(pid, text, press, prefix):
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi, GLib

    # Reading via AT-SPI does not inject or change the renderer. For button press,
    # use the actual accessible control and the VM's X11 display, not a script.
    while GLib.MainContext.default().pending():
        GLib.MainContext.default().iteration(False)
    desktop = Atspi.get_desktop(0)
    queue = []
    for index in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(index)
        if app and app.get_process_id() == pid:
            queue.append(app)
    for node in queue:
        try:
            state = node.get_state_set()
            name = node.get_name() or ""
            match = name.startswith(text) if prefix else name == text
            if match and state.contains(Atspi.StateType.SHOWING):
                if not press:
                    return True
                if (node.get_role() == Atspi.Role.PUSH_BUTTON and state.contains(Atspi.StateType.ENABLED)
                        and node.get_component_iface()):
                    node.scroll_to(Atspi.ScrollType.ANYWHERE)
                    rect = node.get_extents(Atspi.CoordType.SCREEN)
                    if rect.width > 0 and rect.height > 0 and rect.x >= 0 and rect.y >= 0:
                        subprocess.run(["xdotool", "mousemove", str(rect.x + rect.width // 2),
                                        str(rect.y + rect.height // 2), "click", "1"], check=True, timeout=5)
                        return True
            for index in range(node.get_child_count()):
                item = node.get_child_at_index(index)
                if item:
                    queue.append(item)
        except GLib.Error:
            continue
    return False

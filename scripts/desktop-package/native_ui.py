"""Drive existing updater controls through the OS accessibility tree, never IPC."""
from __future__ import annotations

import os
import platform
import subprocess
from pathlib import Path

from install import windows_powershell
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

    def query(self, pid, text, *, press=False, prefix=False, invoke=False):
        if self.system == "Linux":
            return linux(pid, text, press, prefix)
        flags = ("invoke" if invoke else "press" if press else "observe", "prefix" if prefix else "exact")
        env = os.environ.copy()
        if self.system == "Darwin":
            args = [self.driver, str(pid), text, *flags]
        else:
            windows_args, env = windows_powershell(env)
            args = [*windows_args, "-MTA", "-File", HERE / "native-uia.ps1"]
        env.update({"JUNBAN_UI_PID": str(pid), "JUNBAN_UI_TEXT": text,
                    "JUNBAN_UI_ACTION": flags[0], "JUNBAN_UI_MATCH": flags[1]})
        result = subprocess.run(args, capture_output=True, text=True, env=env, timeout=15)
        if result.returncode == 77:
            raise HostedUiUnavailable(result.stderr.strip() or result.stdout.strip())
        if result.returncode == 3:
            return False
        if result.returncode:
            detail = (result.stderr or result.stdout).strip()
            raise RuntimeError(f"{self.system} native UI probe exited {result.returncode}: {detail}")
        return True

    def observe(self, pid, text, *, prefix=False, seconds=40):
        wait_for(f"visible accessibility element {text!r} (PID {pid})",
                 lambda: self.query(pid, text, prefix=prefix), seconds)

    def click(self, pid, text, *, prefix=False, seconds=25):
        wait_for(f"working native control {text!r} (PID {pid})",
                 lambda: self.query(pid, text, press=True, prefix=prefix), seconds)

    def navigate(self, pid, text):
        if self.system != "Windows":
            return self.click(pid, text)
        # Ordinary navigation does not require a trusted mouse gesture.
        wait_for(f"working native navigation control {text!r} (PID {pid})",
                 lambda: self.query(pid, text, invoke=True), 25)

    def about(self, pid, *, configured=True):
        self.click(pid, "Settings")
        self.click(pid, "About")
        self.observe(pid, "Check for updates" if configured
                     else "Updates are not configured for this installation.")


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
            if not name and not press and (text_iface := node.get_text_iface()):
                name = Atspi.Text.get_text(text_iface, 0, min(Atspi.Text.get_character_count(text_iface), 512)) or ""
            match = name.startswith(text) if prefix else name == text
            if match and not press and state.contains(Atspi.StateType.SHOWING):
                return True
            if (match and press and node.get_role() == Atspi.Role.PUSH_BUTTON
                    and state.contains(Atspi.StateType.ENABLED) and node.get_component_iface()):
                node.scroll_to(Atspi.ScrollType.ANYWHERE)
                rect = node.get_extents(Atspi.CoordType.SCREEN)
                x, y = rect.x + rect.width // 2, rect.y + rect.height // 2
                if rect.width > 0 and rect.height > 0 and 0 <= x < 1440 and 0 <= y < 1000:
                    subprocess.run(["xdotool", "mousemove", str(x), str(y), "click", "1"], check=True, timeout=5)
                    return True
            for index in range(node.get_child_count()):
                item = node.get_child_at_index(index)
                if item:
                    queue.append(item)
        except GLib.Error:
            continue
    return False

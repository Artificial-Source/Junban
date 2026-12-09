"""Drive existing updater controls through the OS accessibility tree, never IPC."""
from __future__ import annotations

import os
import platform
import re
import subprocess
import tempfile
import time
from pathlib import Path

from smoke import wait_for
from windows_mouse import click as click_windows

HERE = Path(__file__).resolve().parent
# Match desktop-qa's successful workspace UIA launch and inherited environment.
WINDOWS_UIA_SHELL = ("powershell", "-NoProfile", "-NonInteractive")


class HostedUiUnavailable(RuntimeError):
    """The runner itself did not grant accessible desktop interaction."""


class NativeUi:
    def __init__(self, scratch):
        self.system = platform.system()
        self.last_windows_trace = ""
        self.last_mouse_refusal = ""
        self.task_window = {}
        if self.system == "Darwin":
            self.driver = scratch / "native-ax"
            subprocess.run(["swiftc", "-o", self.driver, HERE / "native-ax.swift"], check=True, timeout=60)

    def query(self, pid, text, *, press=False, prefix=False, invoke=False):
        if self.system == "Linux":
            return linux(pid, text, press, prefix, invoke)
        flags = ("invoke" if invoke else "press" if press else "observe", "prefix" if prefix else "exact")
        if self.system == "Windows":
            args = [*WINDOWS_UIA_SHELL, "-File", HERE / "native-uia.ps1"]
            env = {**os.environ, "JUNBAN_UI_PID": str(pid), "JUNBAN_UI_TEXT": text,
                   "JUNBAN_UI_ACTION": flags[0], "JUNBAN_UI_MATCH": flags[1]}
            # A file retains flushed milestones even when Windows's pipe
            # reader has not reached EOF at the subprocess deadline.
            started = time.monotonic()
            with tempfile.TemporaryFile() as trace:
                try:
                    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=trace, env=env, timeout=15)
                except subprocess.TimeoutExpired as error:
                    self._read_windows_trace(trace, pid, started)
                    raise RuntimeError(f"Windows UIA {flags[0]} timed out: {self.last_windows_trace}") from error
                except OSError as error:
                    self._read_windows_trace(trace, pid, started)
                    code = getattr(error, "winerror", error.errno)
                    raise RuntimeError(f"Windows UIA {flags[0]} could not launch PowerShell (OS error {code}): "
                                       f"{self.last_windows_trace}") from None
                self._read_windows_trace(trace, pid, started)
            detail = self.last_windows_trace
        else:
            result = subprocess.run([self.driver, str(pid), text, *flags], capture_output=True, text=True, timeout=15)
            detail = (result.stderr or result.stdout).strip()
        if result.returncode == 77:
            if self.system == "Windows":
                detail = f"Windows runner has no interactive desktop in this session\n{detail}"
            raise HostedUiUnavailable(detail)
        if result.returncode == 3:
            return False
        if result.returncode:
            raise RuntimeError(f"{self.system} native UI probe exited {result.returncode}: {detail}")
        if self.system == "Windows" and press and not invoke:
            if refusal := click_windows(pid, result.stdout):
                self.last_mouse_refusal = f"Win32 refused native mouse input: {refusal}"
                return False
        return True

    def _read_windows_trace(self, trace, pid, started):
        trace.seek(0)
        detail = "\n".join(line.removeprefix("uia-stage: ") for line in
                           trace.read(4096).decode("utf-8", errors="replace").splitlines()
                           if line.startswith("uia-stage: "))
        match = re.search(r" selected hwnd=(\d+)", detail)
        selected = int(match[1]) if match else None
        task_window = self.task_window.get(pid)
        same = selected == task_window if selected and task_window else "unknown"
        self.last_windows_trace = (
            f"PID={pid} task_witness_hwnd={task_window or 'unavailable'} same_hwnd={same} "
            f"elapsed_ms={int((time.monotonic() - started) * 1000)}\n"
            f"{detail or 'PowerShell emitted no startup milestone'}"
        )

    def witness_task_window(self, pid, title):
        if self.system != "Windows":
            return
        driver = HERE.parent / "desktop-qa" / "workspace-uia.ps1"
        try:
            result = subprocess.run([*WINDOWS_UIA_SHELL, "-File", driver, "-AppPid", str(pid), "-TaskTitle", title],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=20)
        except (OSError, subprocess.TimeoutExpired):
            return
        witness = result.stdout.strip()
        if result.returncode == 0 and re.fullmatch(r"[1-9][0-9]*", witness):
            self.task_window[pid] = int(witness)

    def _wait(self, label, condition, seconds):
        self.last_windows_trace = ""
        self.last_mouse_refusal = ""
        wait_for(label, condition, seconds, failure_detail=self._failure_detail)

    def _failure_detail(self):
        return "\n".join(filter(None, (self.last_windows_trace, self.last_mouse_refusal)))

    def observe(self, pid, text, *, prefix=False, seconds=40):
        self._wait(f"visible accessibility element {text!r} (PID {pid})",
                   lambda: self.query(pid, text, prefix=prefix), seconds)

    def click(self, pid, text, *, prefix=False, seconds=25):
        self._wait(f"working native control {text!r} (PID {pid})",
                   lambda: self.query(pid, text, press=True, prefix=prefix), seconds)

    def navigate(self, pid, text):
        if self.system == "Darwin":
            return self.click(pid, text)
        # Only ordinary navigation may also follow links. Consent still requires a button press.
        self._wait(f"working native navigation control {text!r} (PID {pid})",
                   lambda: self.query(pid, text, invoke=True), 25)

    def about(self, pid, *, configured=True):
        self.navigate(pid, "Settings")
        if self.system == "Windows":
            self.observe(pid, "Close settings")
        self.navigate(pid, "About")
        self.observe(pid, "Check for updates" if configured
                     else "Updates are not configured for this installation.")


def linux(pid, text, press, prefix, navigate):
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
            if match and not (press or navigate) and state.contains(Atspi.StateType.SHOWING):
                return True
            role = node.get_role()
            actionable = role == Atspi.Role.PUSH_BUTTON or (navigate and role == Atspi.Role.LINK)
            if (match and (press or navigate) and actionable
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

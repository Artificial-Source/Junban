"""Give the private input desktop its own Explorer for the NSIS user handoff."""
import ctypes as c
import os
import subprocess
import sys
import time
from pathlib import Path


def desktops():
    user = c.windll.user32
    user.OpenInputDesktop.restype = user.GetThreadDesktop.restype = c.c_void_p
    active = user.OpenInputDesktop(0, False, 1)  # DESKTOP_READOBJECTS
    try:
        names = []
        for handle in (active, user.GetThreadDesktop(c.windll.kernel32.GetCurrentThreadId())):
            name = c.create_unicode_buffer(256)
            size = c.c_uint32()
            if not user.GetUserObjectInformationW(c.c_void_p(handle), 2, name, c.sizeof(name), c.byref(size)):
                raise c.WinError()
            names.append(name.value)
        return names
    finally:
        if active:
            user.CloseDesktop(c.c_void_p(active))


def shell_pid():
    user = c.windll.user32
    user.GetShellWindow.restype = c.c_void_p
    pid = c.c_uint32()
    user.GetWindowThreadProcessId(c.c_void_p(user.GetShellWindow()), c.byref(pid))
    return pid.value


def run(arguments):
    active, thread = desktops()
    if (os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"
            or active != thread or not active.startswith("Junban-") or shell_pid()):
        raise RuntimeError("Explorer requires an empty, active Junban desktop on a hosted runner")
    # NSIS RunAsUser obtains its user from the desktop shell. Do not launch
    # the successor ourselves or use the Explorer on the original desktop.
    with subprocess.Popen([Path(os.environ["SystemRoot"]) / "explorer.exe"]) as shell:
        try:
            deadline = time.monotonic() + 15
            while shell_pid() != shell.pid:
                if shell.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError("Explorer did not become the shell of the test desktop")
                time.sleep(0.1)
            return subprocess.call([sys.executable, *arguments])
        finally:
            if shell.poll() is None:
                shell.terminate()  # only the private Explorer process we launched


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))

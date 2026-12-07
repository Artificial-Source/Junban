"""Launch the installed-toolchain pilot, require a real mapped window (not just a living PID)."""

import os
from pathlib import Path
import platform
import subprocess
import tempfile
import time


def observer(scratch):
    system = platform.system()
    if system == "Linux":
        return lambda pid, title: (
            subprocess.run(
                [
                    "xdotool",
                    "search",
                    "--onlyvisible",
                    "--all",
                    "--pid",
                    str(pid),
                    "--name",
                    "^" + title + "$",
                ],
                stdout=subprocess.DEVNULL,
            ).returncode
            == 0
        )
    if system == "Windows":
        import ctypes
        from ctypes import wintypes

        user = ctypes.windll.user32
        user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user.IsWindowVisible.argtypes = [wintypes.HWND]
        user.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]

        def visible(pid, title):
            found = False

            @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
            def window(handle, _):
                nonlocal found
                proc = wintypes.DWORD()
                user.GetWindowThreadProcessId(handle, ctypes.byref(proc))
                if proc.value == pid and user.IsWindowVisible(handle):
                    name = ctypes.create_unicode_buffer(256)
                    user.GetWindowTextW(handle, name, len(name))
                    found |= name.value == title
                return not found

            user.EnumWindows(window, 0)
            return found

        return visible
    # Window titles can be withheld without macOS Screen Recording permission;
    # owner PID, onscreen bounds and normal window layer are public instead.
    source = scratch / "visible.swift"
    source.write_text("""import CoreGraphics
import Foundation
let pid = Int(CommandLine.arguments[1])!
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] ?? []
let found = windows.contains { w in
    guard w[kCGWindowOwnerPID as String] as? Int == pid, w[kCGWindowLayer as String] as? Int == 0,
        let b = w[kCGWindowBounds as String] as? [String:Double] else { return false }
    return b["Width", default:0] > 150 && b["Height", default:0] > 60
}
exit(found ? 0 : 1)
""")
    binary = scratch / "visible"
    subprocess.run(["swiftc", source, "-o", binary], check=True)
    return lambda pid, title: subprocess.run([binary, str(pid)]).returncode == 0


def main():
    binary = Path("target/release/junban-native" + (".exe" if os.name == "nt" else "")).resolve(
        strict=True
    )
    with tempfile.TemporaryDirectory() as directory:
        scratch = Path(directory)
        visible = observer(scratch)
        process = subprocess.Popen([binary, "--data-dir", scratch / "profile"])
        try:
            end = time.monotonic() + 30
            while time.monotonic() < end and process.poll() is None:
                if visible(process.pid, "Junban"):
                    print(f"Observed native window owned by {process.pid}", flush=True)
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError(f"Window not mapped (exit={process.poll()})")
        finally:
            process.terminate()
            process.wait(timeout=10)


if __name__ == "__main__":
    main()

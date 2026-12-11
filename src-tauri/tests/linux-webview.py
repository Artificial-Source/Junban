"""Black-box native shell regression with a small, non-shipping renderer.

Run with a built junban-desktop under junban-heavy; the driver creates its own
Xvfb, D-Bus, home, resources and AppData. Never run against the login session.

For the startup rollback case, build the non-shipping fault fixture with
`cargo rustc -p junban-desktop --features custom-protocol -- --cfg junban_startup_faults`
and pass BIN --startup-rollback [2x.png]. This uses the private X11 QA session.
"""

import ctypes as ct
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess as sp
import sys
import tempfile
import time
import urllib.request
import xml.etree.ElementTree as ET

import dbus
import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi


def accessible(matches):
    queue = [Atspi.get_desktop(0)]
    while queue:
        item = queue.pop()
        try:
            if matches(item):
                return True
            queue.extend(
                item.get_child_at_index(i) for i in range(item.get_child_count())
            )
        except Exception:  # another WebKit process may have just exited
            continue
    return False


def button(name, activate=True):
    # The native window is visible before WebKit has loaded the controls.
    def match(item):
        if item.get_name() != name or item.get_role() != Atspi.Role.PUSH_BUTTON:
            return False
        return not activate or (
            item.get_state_set().contains(Atspi.StateType.ENABLED)
            and item.get_action_iface()
            and item.do_action(0)
        )

    return accessible(match)


def eventually(read, label):
    end = time.monotonic() + 20
    while time.monotonic() < end:
        value = read()
        if value:
            return value
        time.sleep(0.05)
    raise RuntimeError("Timed out: " + label)


def tray_action(pid, label):
    bus = dbus.SessionBus()
    daemon = dbus.Interface(
        bus.get_object("org.freedesktop.DBus", "/org/freedesktop/DBus"),
        "org.freedesktop.DBus",
    )
    for name in bus.list_names():
        if not name.startswith(":"):
            continue
        try:
            if daemon.GetConnectionUnixProcessID(name) != pid:
                continue
        except dbus.DBusException:
            continue
        paths = ["/"]
        while paths:
            path = paths.pop()
            obj = bus.get_object(name, path, introspect=False)
            try:
                node = ET.fromstring(
                    obj.Introspect(dbus_interface="org.freedesktop.DBus.Introspectable")
                )
            except dbus.DBusException:
                continue
            if node.find("interface[@name='com.canonical.dbusmenu']") is not None:
                menu = dbus.Interface(obj, "com.canonical.dbusmenu")
                _, layout = menu.GetLayout(0, 1, ["label"])
                labels = {
                    str(props.get("label", "")).replace("_", ""): item
                    for item, props, _ in layout[2]
                }
                assert all(
                    x in labels
                    for x in (
                        "Show Junban",
                        "Hide Junban",
                        "Quick Capture",
                        "Quit Junban",
                    )
                ), labels
                menu.Event(
                    labels[label],
                    "clicked",
                    dbus.Int32(0, variant_level=1),
                    dbus.UInt32(0),
                )
                return
            paths += [
                path.rstrip("/") + "/" + child.attrib["name"]
                for child in node.findall("node")
            ]
    raise RuntimeError("Junban did not export its native tray menu")


def reserve_capture_key():
    # Keep a real competing X11 client alive for the next Junban startup.
    lib = ct.CDLL("libX11.so.6")

    def api(name, result, *types):
        fn = getattr(lib, name)
        fn.restype, fn.argtypes = result, types
        return fn

    ptr, word, num = ct.c_void_p, ct.c_ulong, ct.c_int
    display = api("XOpenDisplay", ptr, ct.c_char_p)(None)
    assert display
    root = api("XDefaultRootWindow", word, ptr)(display)
    key = api("XKeysymToKeycode", ct.c_ubyte, ptr, word)(display, ord("j"))
    api("XGrabKey", num, ptr, num, ct.c_uint, word, num, num, num)(
        display, key, 4 | 8, root, 0, 1, 1
    )
    api("XSync", num, ptr, num)(display, 0)
    return lambda: api("XCloseDisplay", num, ptr)(display)


def tray_watcher():
    ready = Path.home() / "tray-ready"
    ready.unlink(missing_ok=True)
    script = Path(__file__).resolve().parents[2] / "scripts/desktop-qa/tray.py"
    watcher = sp.Popen([sys.executable, script])
    eventually(ready.exists, "private StatusNotifierWatcher host")
    return watcher


def window_controls(w, click, is_visible, restore):
    def xdo(*args):
        return sp.check_output(["xdotool", *map(str, args)], text=True)

    def geom():
        result = xdo("getwindowgeometry", "--shell", w)
        props = dict(line.split("=", 1) for line in result.splitlines())
        return tuple(int(props[k]) for k in ("X", "Y", "WIDTH", "HEIGHT"))

    def maximized():
        return "MAXIMIZED_HORZ" in sp.check_output(
            ["xprop", "-id", w, "_NET_WM_STATE"], text=True
        )

    def drag(x, y, h, v):
        xdo(
            "mousemove",
            "--window",
            w,
            x,
            y,
            "mousedown",
            1,
            "sleep",
            0.15,
            "mousemove_relative",
            "--",
            5,
            5,
            "sleep",
            0.1,
            "mousemove_relative",
            "--",
            h,
            v,
            "sleep",
            0.1,
            "mouseup",
            1,
        )

    # These regions call Junban IPC from real mouse events, not a WM hotkey.
    before = geom()
    drag(200, 110, 24, 18)
    eventually(
        lambda: geom()[:2] != before[:2], "title surface moves the native window"
    )
    before = geom()
    drag(200, 150, -80, -60)
    eventually(lambda: geom()[2:] != before[2:], "grip resizes the native window")
    xdo("mousemove", "--window", w, 200, 110, "click", "--repeat", 2, "--delay", 90, 1)
    eventually(maximized, "double-click title maximizes")
    click(w, 825, 42)
    eventually(lambda: not maximized(), "maximize button restores previous geometry")
    click(w, 975, 42)
    eventually(lambda: not is_visible(), "minimize button unmaps window")
    restore()
    eventually(is_visible, "normal activation unminimizes")


def native_titlebar(ids):
    if len(ids) != 1:
        return False
    frame = sp.check_output(["xprop", "-id", ids[0], "_NET_FRAME_EXTENTS"], text=True)
    if "=" not in frame:
        return False
    left, right, top, bottom = map(int, frame.split("=", 1)[1].split(","))
    return top > max(left, right, bottom)


def metadata():
    runtime = Path(os.environ["XDG_DATA_HOME"]) / "junban/runtime.json"
    return json.loads(runtime.read_text()) if runtime.exists() else None


def api(path, content=None):
    token = Path(os.environ["XDG_DATA_HOME"]) / "junban/access-token"
    req = urllib.request.Request(
        "http://" + metadata()["address"] + path,
        data=content,
        headers={
            "Authorization": "Bearer " + token.read_text().strip(),
            "Content-Type": "application/octet-stream",
        },
    )
    with urllib.request.urlopen(req, timeout=5) as response:
        return response.read()


def tasks():
    data = json.loads(api("/api/v1/tasks"))
    return [row["title"] for row in data["tasks"]]


def windows(title):
    r = sp.run(
        ["xdotool", "search", "--onlyvisible", "--name", "^" + title + "$"],
        capture_output=True,
        text=True,
    )
    return r.stdout.split()


def check_startup_rollback(binary, screenshot=None):
    fault = Path.home() / "fail-workspace-windows"
    fault.touch()
    proc = sp.Popen(
        [binary, "--quick-capture"],
        env={**os.environ, "JUNBAN_TEST_STARTUP_FAULT": str(fault)},
        start_new_session=True,
    )
    try:
        eventually(lambda: button("Restart Junban", False), "startup restart offered")
        assert button("Quit", False) and not button("Retry", False)
        original = metadata()
        assert original["pid"] == proc.pid
        # The failed capture still exists. A forwarded activation must not reopen it
        # or release its port. The same owner still serves the same profile.
        sp.run([binary, "--quick-capture"], check=True, timeout=8)
        assert not windows("Junban Quick Capture")
        backup = api("/api/v1/backup")
        assert metadata() == original
        if screenshot:
            (window,) = windows("Junban")
            sp.run(["import", "-window", window, screenshot], check=True)

        # Even an explicit Quit must not release the owner while the window
        # still cannot be destroyed; wait for the second close to report back.
        assert button("Quit")
        eventually(
            lambda: accessible(
                lambda item: (text := item.get_text_iface())
                and "injected workspace window failure" in Atspi.Text.get_text(text, 0, -1)
            ),
            "Quit reports that cleanup still failed",
        )
        assert metadata() == original and not button("Retry", False)
        fault.unlink()
        assert button("Restart Junban")
        assert proc.wait(timeout=15) == 0
        successor = eventually(metadata, "replacement discovery")
        assert successor["pid"] != original["pid"]
        eventually(lambda: "main ready" in tasks(), "fresh workspace")
        sp.run([binary, "--quick-capture"], check=True, timeout=8)
        eventually(lambda: "capture refused main status" in tasks(), "fresh capture")
        assert json.loads(api("/api/v1/backup/restore", backup))["restart_required"]
        eventually(
            lambda: button("Quit Junban", False), "successor observes external restore"
        )
        assert not windows("Junban Quick Capture")
        assert button("Quit Junban")
        eventually(lambda: not metadata(), "replacement releases owner")
        print("PASS double startup failure, retained owner, fresh restart and external restore")
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        proc.wait(timeout=5)


def check(binary):
    home = Path.home()
    downloads = home / "Downloads"
    profile = Path(os.environ["XDG_DATA_HOME"]) / "junban"
    runtime = profile / "runtime.json"
    downloads.mkdir()
    config = Path(os.environ["XDG_CONFIG_HOME"])
    config.mkdir()
    (config / "user-dirs.dirs").write_text('XDG_DOWNLOAD_DIR="$HOME/Downloads"\n')
    previous = downloads / "junban.junban-backup"
    previous.write_bytes(b"preserve existing")
    wm = None
    if command := shutil.which("openbox"):
        wm = sp.Popen([command, "--sm-disable"])
        eventually(
            lambda: (
                "window id #"
                in sp.check_output(
                    ["xprop", "-root", "_NET_SUPPORTING_WM_CHECK"], text=True
                )
            ),
            "private window manager ready",
        )
    watcher = tray_watcher()
    proc = sp.Popen([binary, "--hidden"], start_new_session=True)

    def centered_capture(w):
        size = sp.check_output(["xdotool", "getdisplaygeometry"], text=True).split()
        geom = sp.check_output(
            ["xdotool", "getwindowgeometry", "--shell", w], text=True
        )
        props = dict(line.split("=", 1) for line in geom.splitlines())
        return [int(props[k]) for k in ("X", "Y", "WIDTH", "HEIGHT")] == [
            (int(size[0]) - 680) // 2,
            (int(size[1]) - 140) // 2,
            680,
            140,
        ]

    def click(w, x, y):
        sp.run(
            [
                "xdotool",
                "windowraise",
                w,
                "windowfocus",
                w,
                "mousemove",
                "--window",
                w,
                str(x),
                str(y),
                "click",
                "1",
            ],
            check=True,
        )

    try:
        initial = eventually(metadata, "hidden owner publishes discovery")
        assert not windows("Junban") and not windows("Junban Quick Capture")
        sp.run([binary, "--quick-capture"], check=True, timeout=8)
        eventually(
            lambda: "capture refused main status" in tasks(),
            "capture can bootstrap but cannot invoke main status",
        )
        assert windows("Junban Quick Capture") and not windows("Junban")
        capture = windows("Junban Quick Capture")[0]
        eventually(
            lambda: centered_capture(capture), "680x140 centered capture on first open"
        )
        sp.run(["xdotool", "windowmove", capture, "0", "0"], check=True)
        sp.run(["xdotool", "windowfocus", capture, "key", "Escape"], check=True)
        eventually(
            lambda: not windows("Junban Quick Capture"), "capture hides on Escape"
        )
        sp.run([binary], check=True, timeout=8)
        eventually(lambda: "main ready" in tasks(), "main ready")
        if wm is not None:
            window_controls(
                windows("Junban")[0],
                click,
                lambda: windows("Junban"),
                lambda: sp.run([binary], check=True, timeout=8),
            )
        click(windows("Junban")[0], 525, 42)
        eventually(lambda: not windows("Junban"), "tray hides but retains workspace")
        watcher.terminate()
        watcher.wait(timeout=3)
        eventually(lambda: windows("Junban"), "lost tray reveals hidden workspace")
        assert metadata()["pid"] == initial["pid"]
        watcher = tray_watcher()
        tray_action(initial["pid"], "Hide Junban")
        eventually(lambda: not windows("Junban"), "returning tray can hide workspace")
        registration = config / "autostart/org.artificialsource.junban.desktop"
        argv = shlex.split(
            next(
                line[5:]
                for line in registration.read_text().splitlines()
                if line.startswith("Exec=")
            )
        )
        assert argv == ["/usr/bin/env", str(binary).replace("%", "%%"), "--hidden"]
        sp.run(["gio", "launch", registration], check=True, timeout=8)
        assert not windows("Junban")
        sp.run(["xdotool", "key", "ctrl+alt+j"], check=True)
        eventually(
            lambda: windows("Junban Quick Capture"),
            "registered global shortcut opens capture",
        )
        eventually(
            lambda: centered_capture(capture), "680x140 centered capture after reopen"
        )
        tray_action(initial["pid"], "Show Junban")
        window = eventually(lambda: windows("Junban"), "visible main")[0]
        click(window, 380, 42)
        eventually(
            lambda: "voice gate closed after active input" in tasks(), "voice gate"
        )
        click(window, 60, 42)

        def exported():
            rows = tasks()
            for row in rows:
                if row.startswith("export error:"):
                    raise RuntimeError(row)
            return "published: junban (1).junban-backup" in rows

        eventually(exported, "WKGTK backup callback and receipt")
        assert previous.read_bytes() == b"preserve existing"
        pending = "Synthetic unsubmitted restore draft"
        sp.run([binary, "--quick-capture"], check=True, timeout=8)
        w = eventually(
            lambda: windows("Junban Quick Capture"), "capture open for draft"
        )[0]
        click(w, 75, 12)
        sp.run(["xdotool", "type", "--", pending], check=True)
        restored = json.loads(
            api(
                "/api/v1/backup/restore",
                (downloads / "junban (1).junban-backup").read_bytes(),
            )
        )
        assert restored["restart_required"]
        eventually(
            lambda: not windows("Junban Quick Capture"),
            "external restore destroys capture",
        )
        sp.run([binary, "--quick-capture"], check=True, timeout=8)
        eventually(
            lambda: button("Restart Junban", False),
            "external restore exposes restart-only main",
        )
        assert not windows("Junban Quick Capture")
        assert button("Quit Junban", False)
        if wm:
            eventually(
                lambda: native_titlebar(windows("Junban")),
                "external restore re-enables native titlebar before restart",
            )
        # Simulate the package manager removing the running image. Restart must
        # launch the original installed PATH, not Linux's now-renamed image.
        old_binary = binary.with_suffix(".replaced")
        binary.rename(old_binary)
        eventually(lambda: button("Restart Junban"), "restart from server cutover page")
        eventually(lambda: not runtime.exists(), "old owner drained before relaunch")
        eventually(lambda: button("Restart Junban", False), "restart after failed spawn")
        assert not button("Retry", False)
        shutil.copy2(old_binary, binary)
        eventually(lambda: button("Restart Junban"), "restart after repairing installation")
        successor = eventually(
            lambda: m if (m := metadata()) and m["pid"] != initial["pid"] else None,
            "visible successor owns listener",
        )
        eventually(lambda: windows("Junban"), "main visible without forwarded --hidden")
        eventually(
            lambda: tasks().count("main ready") == 2,
            "restored task and new main are live",
        )
        assert "capture refused main status" in tasks() and not any(
            t.startswith("published:") for t in tasks()
        )
        assert proc.wait(timeout=5) == 0
        assert pending not in tasks(), "a recovered draft must never replay itself"
        sp.run([binary, "--quick-capture"], check=True, timeout=8)
        eventually(
            lambda: tasks().count("capture refused main status") >= 2,
            "successor capture ready",
        )
        new_capture = windows("Junban Quick Capture")[0]
        sp.run(["xdotool", "windowfocus", new_capture, "key", "Return"], check=True)
        eventually(
            lambda: tasks().count(pending) == 1, "explicit Enter saves preserved draft"
        )
        sp.run(["xdotool", "windowfocus", new_capture, "key", "ctrl+q"], check=True)
        eventually(
            lambda: not runtime.exists(), "focused capture Ctrl+Q drains the owner"
        )
        singleton = "org.artificialsource.junban.SingleInstance"
        eventually(
            lambda: not dbus.SessionBus().name_has_owner(singleton),
            "Quit releases singleton",
        )
        regular = sp.Popen([binary])
        try:
            eventually(
                lambda: metadata() and tasks().count("main ready") >= 3,
                "new main ready",
            )
            sp.run(
                ["xdotool", "windowfocus", windows("Junban")[0], "key", "ctrl+q"],
                check=True,
            )
            assert regular.wait(timeout=8) == 0
            assert not runtime.exists(), "focused main Ctrl+Q drains the owner"
        finally:
            if regular.poll() is None:
                regular.kill()
                regular.wait()
        watcher.terminate()
        watcher.wait(timeout=3)
        registration.write_text("[Desktop Entry]\nType=Application\nName=Foreign\n")
        release_key = reserve_capture_key()
        without_tray = sp.Popen([binary, "--hidden"])
        try:
            eventually(lambda: windows("Junban"), "no tray host makes login visible")
            eventually(
                lambda: (
                    metadata()
                    and "only login control unavailable" in tasks()
                    and "shortcut registration conflict visible" in tasks()
                ),
                "unrelated status and plugin warning survive login and shortcut errors",
            )
            click(windows("Junban")[0], 525, 42)
            assert without_tray.wait(timeout=8) == 0
            assert not runtime.exists() and "Foreign" in registration.read_text()
        finally:
            release_key()
            if without_tray.poll() is None:
                without_tray.kill()
                without_tray.wait()
        (profile / "recovery-required.json").write_text(
            '{"version":1,"reason":"catastrophic_restore"}'
        )
        recovery = sp.Popen([binary, "--quick-capture"])
        try:
            eventually(
                lambda: button("Quit Junban", False),
                "recovery-only main has a reachable Quit",
            )
            assert not windows("Junban Quick Capture")
            if wm:
                eventually(
                    lambda: native_titlebar(windows("Junban")),
                    "recovery boots with native decorations",
                )
            assert button("Quit Junban")
            assert recovery.wait(timeout=8) == 0
        finally:
            if recovery.poll() is None:
                recovery.kill()
                recovery.wait()
        bad_data = home / "blocked-appdata"
        bad_data.touch()
        broken = sp.Popen(
            [binary, "--hidden"], env={**os.environ, "XDG_DATA_HOME": str(bad_data)}
        )
        try:
            eventually(lambda: windows("Junban"), "hidden startup error is visible")
            assert not (bad_data / "junban/runtime.json").exists()
            bad_data.unlink()
            bad_data.mkdir()

            eventually(lambda: button("Retry"), "enabled Retry after repairing appdata")
            eventually(
                lambda: (bad_data / "junban/runtime.json").exists(),
                "Retry opens workspace",
            )
            eventually(lambda: button("Quit"), "independent main Quit")
            assert broken.wait(timeout=5) == 0
        finally:
            if broken.poll() is None:
                broken.kill()
                broken.wait(timeout=3)
        print(
            "PASS hidden startup, capture-only admission, XDG login, native shortcut/tray, mic gate, GTK backup collision, restore, failed spawn/visible restart, boot Retry, Quit",
            flush=True,
        )
    finally:
        if watcher.poll() is None:
            watcher.terminate()
            watcher.wait(timeout=3)
        if wm is not None:
            wm.terminate()
            wm.wait(timeout=3)
        # Only the process group we created. The explicit successor inherits it.
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=3)
        except sp.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--isolated":
        check(Path(sys.argv[2]))
    elif sys.argv[1] == "--isolated-rollback":
        check_startup_rollback(Path(sys.argv[2]), *sys.argv[3:])
    else:
        src = Path(sys.argv[1]).resolve(strict=True)
        with tempfile.TemporaryDirectory(prefix="junban-native-probe-") as tmp:
            base = Path(tmp)
            binary = base / "Jun ban 25%/target/debug/junban-desktop"
            binary.parent.mkdir(parents=True)
            (binary.parent / ".cargo-lock").touch()
            shutil.copy2(src, binary)
            dist = binary.parent / "dist"
            dist.mkdir()
            for name in ["index.html", "capture.html"]:
                (dist / name).write_text(
                    '<!doctype html><link rel="stylesheet" href="/test.css"><button id="backup" data-desktop-download>Backup</button><button id="restart">Restart</button><button id="voice" data-desktop-voice>Voice</button><button id="close">Close</button><button id="quit">Quit</button><button id="toggleMaximize">Maximize</button><button id="minimize">Minimize</button><div id="drag">Title</div><div id="resize">Resize</div><script defer src="/test.js"></script>'
                )
            (dist / "test.css").write_text(
                "html,body {margin:0} button {width:150px;height:85px} #drag,#resize {height:40px}"
            )
            shutil.copyfile(
                Path(__file__).with_name("webview-probe.js"), dist / "test.js"
            )
            root = Path(__file__).resolve().parents[2]
            if sys.argv[2:3] == ["--startup-rollback"]:
                runner = root / "scripts/desktop-qa/x11-session.sh"
                sp.run(
                    [
                        runner,
                        "env",
                        "GDK_SCALE=2",
                        "LIBGL_ALWAYS_SOFTWARE=1",
                        sys.executable,
                        __file__,
                        "--isolated-rollback",
                        binary,
                        *sys.argv[3:],
                    ],
                    check=True,
                    timeout=100,
                )
                sys.exit(0)
            home = base / "home"
            home.mkdir()
            runtime = base / "run"
            runtime.mkdir(mode=0o700)
            env = {
                "PATH": os.environ["PATH"],
                "HOME": str(home),
                "XDG_DATA_HOME": str(home / "data"),
                "XDG_CACHE_HOME": str(home / "cache"),
                "XDG_CONFIG_HOME": str(home / "config"),
                "XDG_RUNTIME_DIR": str(runtime),
                "XDG_SESSION_TYPE": "x11",
                "GDK_BACKEND": "x11",
                "APPIMAGE": "/usr/bin/false",
                "GTK_MODULES": "atk-bridge",
                "LIBGL_ALWAYS_SOFTWARE": "1",
                "LC_ALL": "C.UTF-8",
            }
            if "JUNBAN_TEST_WM_LIB_DIR" in os.environ:
                env["LD_LIBRARY_PATH"] = os.environ["JUNBAN_TEST_WM_LIB_DIR"]
            for name in ("XDG_CONFIG_DIRS", "XDG_DATA_DIRS"):
                if name in os.environ:
                    env[name] = os.environ[name]
            sp.run(
                [
                    "xvfb-run",
                    "-a",
                    "dbus-run-session",
                    "--",
                    sys.executable,
                    __file__,
                    "--isolated",
                    binary,
                ],
                env=env,
                check=True,
                timeout=180,
            )

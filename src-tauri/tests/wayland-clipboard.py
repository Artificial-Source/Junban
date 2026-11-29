"""GTK/Wayland copy and delayed paste, with no X server, on a disposable GNOME monitor.

Usage: junban-heavy python3 src-tauri/tests/wayland-clipboard.py <debug desktop binary>.
Only the generated test profile and its synthetic clipboard are read.
"""

import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import tempfile
import time


def wait(probe, label, seconds=18):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        result = probe()
        if result:
            return result
        time.sleep(0.08)
    raise RuntimeError(label)


def find_button(name):
    from gi.repository import Atspi

    todo = [Atspi.get_desktop(0)]
    while todo:
        item = todo.pop()
        try:
            if item.get_name() == name and item.get_role() == Atspi.Role.PUSH_BUTTON:
                return item
            todo.extend(
                item.get_child_at_index(i) for i in range(item.get_child_count())
            )
        except Exception:
            continue
    return None


def paste():
    import gi

    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk, Gdk, GLib

    display = Gdk.Display.get_default()
    assert (
        display and "Wayland" in display.__gtype__.name and "DISPLAY" not in os.environ
    )
    expected = (
        (Path(os.environ["XDG_DATA_HOME"]) / "junban/access-token").read_text().strip()
    )
    window = Gtk.Window(title="Disposable GTK paste client")
    field = Gtk.Entry()
    window.add(field)
    window.show_all()
    window.present()
    field.grab_focus()
    clipboard = Gtk.Clipboard.get_for_display(display, Gdk.SELECTION_CLIPBOARD)
    matched = []

    def receive(_, text):
        if text == expected:
            matched.append(True)
            Gtk.main_quit()

    def request():
        if window.is_active():
            clipboard.request_text(receive)
        return True

    GLib.timeout_add(120, request)
    GLib.timeout_add_seconds(8, lambda: (Gtk.main_quit(), False)[1])
    Gtk.main()
    if not matched:
        raise RuntimeError("focused second GTK client did not receive expected bytes")


def isolated(binary):
    import dbus, gi

    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi

    assert "DISPLAY" not in os.environ and "WAYLAND_SOCKET" not in os.environ
    sp.run(
        [
            "gsettings",
            "set",
            "org.gnome.desktop.interface",
            "toolkit-accessibility",
            "true",
        ],
        check=True,
    )
    Atspi.init()
    with sp.Popen(
        [
            "gnome-shell",
            "--headless",
            "--wayland",
            "--no-x11",
            "--virtual-monitor",
            "1280x800",
            "--wayland-display",
            os.environ["WAYLAND_DISPLAY"],
        ]
    ) as compositor:
        try:
            wait(
                lambda: (
                    Path(os.environ["XDG_RUNTIME_DIR"]) / os.environ["WAYLAND_DISPLAY"]
                ).is_socket(),
                "private compositor not running",
            )
            with sp.Popen([binary]) as app:
                try:
                    control = wait(
                        lambda: find_button("Copy synthetic token"),
                        "copy control not available",
                    )
                    # Supply real core-seat input. An accessibility action without
                    # a compositor input serial is not a Wayland copy witness.
                    if not control.grab_focus():
                        raise RuntimeError("Junban copy control not focused")
                    bus = dbus.SessionBus()
                    name = "org.gnome.Mutter.RemoteDesktop"
                    remote = dbus.Interface(
                        bus.get_object(name, "/org/gnome/Mutter/RemoteDesktop"), name
                    )
                    session = dbus.Interface(
                        bus.get_object(name, remote.CreateSession()), name + ".Session"
                    )
                    session.Start()
                    try:
                        session.NotifyKeyboardKeycode(dbus.UInt32(28), True)
                        session.NotifyKeyboardKeycode(dbus.UInt32(28), False)
                        wait(
                            lambda: find_button("Copied"),
                            "trusted Wayland keyboard click did not acknowledge Copy",
                        )
                    finally:
                        session.Stop()
                    time.sleep(0.35)
                    sp.run(
                        [sys.executable, __file__, "--paste"], check=True, timeout=12
                    )
                    print(
                        "PASS pure Wayland native Copy followed by delayed paste in a different GTK process",
                        flush=True,
                    )
                finally:
                    app.terminate()
        finally:
            compositor.terminate()


if __name__ == "__main__":
    if sys.argv[1] == "--paste":
        paste()
    elif sys.argv[1] == "--isolated":
        isolated(sys.argv[2])
    else:
        original = Path(sys.argv[1]).resolve(strict=True)
        with tempfile.TemporaryDirectory(prefix="junban-wayland-clipboard-") as tmp:
            root = Path(tmp)
            binary = root / "target/debug/junban-desktop"
            binary.parent.mkdir(parents=True)
            shutil.copy2(original, binary)
            (binary.parent / ".cargo-lock").touch()
            dist = binary.parent / "dist"
            dist.mkdir()
            (dist / "index.html").write_text(
                '<!doctype html><button autofocus data-desktop-copy-token>Copy synthetic token</button><script defer src="/copy.js"></script>'
            )
            (dist / "copy.js").write_text(
                'const button=document.querySelector("button");button.onclick=async()=>{try{await window.__TAURI_INTERNALS__.invoke("desktop_copy_token");button.textContent="Copied"}catch{button.textContent="Copy denied"}};'
            )
            for child in ["run", "home", "config", "cache", "data", "data/junban"]:
                (root / child).mkdir(mode=0o700)
            token = root / "data/junban/access-token"
            token.touch(mode=0o600)
            token.write_text(
                "synthetic-wayland-clipboard-" + os.urandom(32).hex() + "\n"
            )
            env = dict(
                PATH=os.environ["PATH"],
                HOME=str(root / "home"),
                XDG_CONFIG_HOME=str(root / "config"),
                XDG_DATA_HOME=str(root / "data"),
                XDG_CACHE_HOME=str(root / "cache"),
                XDG_RUNTIME_DIR=str(root / "run"),
                GDK_BACKEND="wayland",
                WAYLAND_DISPLAY="junban-copy-test",
                XDG_SESSION_TYPE="wayland",
                XDG_CURRENT_DESKTOP="GNOME",
                LIBGL_ALWAYS_SOFTWARE="1",
                GSETTINGS_BACKEND="keyfile",
                GTK_MODULES="atk-bridge",
                LC_ALL="C.UTF-8",
            )
            sp.run(
                [
                    "dbus-run-session",
                    "--",
                    sys.executable,
                    __file__,
                    "--isolated",
                    binary,
                ],
                env=env,
                check=True,
                timeout=65,
            )

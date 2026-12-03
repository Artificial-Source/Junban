"""GTK/Wayland copy and delayed paste on private Sway, with XWayland disabled.

Usage: python3 src-tauri/tests/wayland-clipboard.py <debug desktop binary> (sway, Xvfb, xdotool).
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
    from gi.repository import Atspi, GLib

    while GLib.MainContext.default().pending():
        GLib.MainContext.default().iteration(False)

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
    observed = set()

    def receive(_, text, *_data):
        observed.add("offered text" if text else "empty selection")
        if text == expected:
            matched.append(True)
            Gtk.main_quit()

    def request():
        if window.is_active():
            observed.add("focused")
            clipboard.request_text(receive)
        return True

    GLib.timeout_add(120, request)
    GLib.timeout_add_seconds(8, lambda: (Gtk.main_quit(), False)[1])
    Gtk.main()
    if not matched:
        raise RuntimeError(
            f"Delayed GTK paste did not match synthetic bytes ({sorted(observed)})"
        )


def isolated(binary):
    import gi

    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi

    # Xvfb backs ONLY the nested compositor's monitor and input devices.
    # Neither clipboard client can connect to it.
    x_host = os.environ.pop("DISPLAY")
    x_env = {**os.environ, "DISPLAY": x_host}
    assert not any(k in os.environ for k in ("DISPLAY", "WAYLAND_DISPLAY", "SWAYSOCK"))
    runtime = Path(os.environ["XDG_RUNTIME_DIR"])
    config = Path.home() / "sway.conf"
    config.write_text(
        "xwayland disable\noutput * mode 1280x800\nseat seat0 fallback true\n"
    )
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
        ["sway", "-c", config],
        env={
            **x_env,
            "WLR_BACKENDS": "x11",
            "WLR_RENDERER": "pixman",
        },
    ) as compositor:
        try:
            display = wait(
                lambda: next(
                    (p for p in runtime.glob("wayland-*") if p.is_socket()), None
                ),
                "no private Wayland display",
            )
            ipc = wait(
                lambda: next(runtime.glob("sway-ipc.*.sock"), None),
                "no private Sway IPC",
            )
            os.environ["WAYLAND_DISPLAY"] = str(display)
            with sp.Popen([binary]) as app:
                try:
                    wait(
                        lambda: find_button("Copy synthetic token"),
                        "copy control missing",
                    )
                    sp.run(
                        ["swaymsg", "-s", str(ipc), f"[pid={app.pid}] focus"],
                        check=True,
                        stdout=sp.DEVNULL,
                    )

                    sp.run(
                        ["xdotool", "mousemove", "400", "250", "click", "1"],
                        env=x_env,
                        check=True,
                    )

                    def acknowledged():
                        if find_button("Copy denied"):
                            raise RuntimeError("Native Copy rejected a focused button")
                        return find_button("Copied")

                    try:
                        wait(acknowledged, "copy acknowledgement", 8)
                    except RuntimeError as error:
                        stage = next(
                            (
                                label
                                for label in (
                                    "Loading",
                                    "Copy synthetic token",
                                    "Copying",
                                    "Copy denied",
                                )
                                if find_button(label)
                            ),
                            "button unavailable",
                        )
                        raise RuntimeError(f"Wayland native click: {stage}") from error
                    time.sleep(0.35)
                    with sp.Popen([sys.executable, __file__, "--paste"]) as reader:
                        try:
                            if reader.wait(timeout=10):
                                raise RuntimeError("Second GTK process did not paste")
                        finally:
                            if reader.poll() is None:
                                reader.kill()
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
                '<!doctype html><link rel="stylesheet" href="/copy.css"><button data-desktop-copy-token>Loading</button><script defer src="/copy.js"></script>'
            )
            (dist / "copy.css").write_text(
                "body{margin:0}button{width:100vw;height:100vh}"
            )
            (dist / "copy.js").write_text(
                'const button=document.querySelector("button");button.onclick=async()=>{button.textContent="Copying";try{await window.__TAURI_INTERNALS__.invoke("desktop_copy_token");button.textContent="Copied"}catch{button.textContent="Copy denied"}};button.textContent="Copy synthetic token";'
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
                XDG_SESSION_TYPE="wayland",
                XDG_CURRENT_DESKTOP="sway",
                LIBGL_ALWAYS_SOFTWARE="1",
                GSETTINGS_BACKEND="keyfile",
                GTK_MODULES="atk-bridge",
                LC_ALL="C.UTF-8",
            )
            if "JUNBAN_TEST_SWAY_LIB_DIR" in os.environ:
                env["LD_LIBRARY_PATH"] = os.environ["JUNBAN_TEST_SWAY_LIB_DIR"]
            sp.run(
                [
                    "xvfb-run",
                    "-a",
                    "-s",
                    "-screen 0 1440x1000x24 -nolisten tcp",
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

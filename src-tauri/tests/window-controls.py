"""Capture real installed controls in desktop-qa/{seat,x11}-session.sh, never a monitor."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/desktop-qa"))
import access
import seat


def command(*args):
    return sp.check_output(args, text=True, timeout=8).strip()


def main(binary, package, dest):
    home = Path.home()
    if os.environ.get("JUNBAN_QA_HOME") != str(home) or (
        home.parent.stat().st_mode & 0o077
    ):
        raise RuntimeError("Run inside the private desktop-qa session wrapper")
    wayland = os.environ.get("GDK_BACKEND") == "wayland"
    if wayland and (
        not os.environ.get("JUNBAN_QA_COMPOSITOR_RUNTIME") or os.environ.get("DISPLAY")
    ):
        raise RuntimeError("Expected isolated native Wayland session")
    if wayland:
        seat.powered_monitor()
    if not wayland and os.environ.get("XDG_CURRENT_DESKTOP") != "OPENBOX":
        raise RuntimeError("Expected private Xvfb/Openbox session")
    dest = dest / ("hyprland" if wayland else "x11")
    dest.mkdir(parents=True, exist_ok=True)
    artifact = {
        "source_revision": package.parent.name,
        "package": package.name,
        "sha256": hashlib.file_digest(package.open("rb"), "sha256").hexdigest(),
    }
    env = {
        k: v
        for k, v in os.environ.items()
        if k
        not in (
            "LD_LIBRARY_PATH",
            "JUNBAN_PLUGIN_HOST",
            "JUNBAN_WEB_ROOT",
            "JUNBAN_DATA_DIR",
            "APPIMAGE",
        )
    }
    p = sp.Popen([binary], cwd=home, env=env, stdin=sp.DEVNULL)

    def window(title):
        if wayland:
            matches = [
                w
                for w in seat.own_windows(p.pid)
                if w["title"] == title and not w["xwayland"]
            ]
            if len(matches) != 1:
                return None
            w = matches[0]
            if not re.fullmatch(r"[0-9a-f]+", w["stableId"]) or not re.fullmatch(
                r"0x[0-9a-f]+", w["address"]
            ):
                raise RuntimeError("Unusable stable toplevel identifier")
            return w
        matches = sp.run(
            [
                "xdotool",
                "search",
                "--onlyvisible",
                "--all",
                "--pid",
                str(p.pid),
                "--name",
                "^" + re.escape(title) + "$",
            ],
            capture_output=True,
            text=True,
            timeout=4,
        ).stdout.splitlines()
        return matches[0] if len(matches) == 1 else None

    def key(k, title="Junban"):
        w = window(title)
        if not w or k not in ("Tab", "Return", "space", "Escape", "ctrl+q"):
            raise RuntimeError("Refusing unowned input")
        if wayland:
            address = w["address"]
            symbol, mods = ("q", "CTRL") if k == "ctrl+q" else (k, "")
            for state in ("down", "up"):
                if (
                    seat.compositor(
                        "eval",
                        f'hl.dispatch(hl.dsp.send_key_state({{key="{symbol}",mods="{mods}",state="{state}",window="address:{address}"}}))',
                    )
                    != "ok"
                ):
                    raise RuntimeError("Targeted key refused")
        else:
            # The entire X server is ours; keep the client mapped and active.
            command("xdotool", "windowactivate", "--sync", w, "key", k)

    def observe(label, role=None):
        return access.observe(label, role=role, onscreen=False)

    def activate(label, role="button", keyname="Return"):
        node = observe(label, role)
        node.grab_focus()
        access.until(
            "focused " + label,
            lambda: node.get_state_set().contains(access.Atspi.StateType.FOCUSED),
        )
        key(keyname)

    def theme(label):
        activate("Settings")
        activate("Appearance")
        activate(label, "radio button", "space")
        access.until(
            "selected " + label,
            lambda: (
                observe(label, "radio button")
                .get_state_set()
                .contains(access.Atspi.StateType.CHECKED)
            ),
        )
        activate("Close settings")

    def screenshot(name, title="Junban", **state):
        w = access.until("owned toplevel " + title, lambda: window(title))
        with tempfile.TemporaryDirectory(dir=home) as tmp:
            image = Path(tmp) / "window.png"
            if wayland:
                command("grim", "-T", w["stableId"], str(image))
                if (window(title) or {}).get("stableId") != w["stableId"]:
                    raise RuntimeError("Window changed during capture")
                geometry = seat.geometry(w)
                geometry["compositor"] = json.loads(seat.compositor("-j", "version"))[
                    "tag"
                ]
                geometry["compositor_fullscreen_state"] = w["fullscreenClient"]
                geometry["method"] = "grim -T owned stableId"
            else:
                command("import", "-window", w, str(image))
                geometry = {
                    "client": access.geometry(w),
                    "display_dpi": 96,
                    "output_scale": 1,
                    "compositor": command("openbox", "--version").splitlines()[0],
                    "method": "import -window owned XID",
                }
            size = command("magick", "identify", "-format", "%w %h", str(image))
            width, height = map(int, size.split())
            # Crop only after grabbing the individual app surface. No desktop
            # pixels enter the pipeline, including on the actual Wayland seat.
            crop_height = min(
                height,
                round(
                    (240 if title != "Junban" else 120)
                    * geometry.get("output_scale", 1)
                ),
            )
            out = dest / (name + ".png")
            command(
                "magick",
                str(image),
                "-crop",
                f"{width}x{crop_height}+0+0",
                "+repage",
                "-strip",
                str(out),
            )
            (dest / (name + ".json")).write_text(
                json.dumps(
                    {
                        **artifact,
                        **geometry,
                        **state,
                        "surface_px": [width, height],
                        "crop_px": [width, crop_height],
                    },
                    indent=2,
                )
                + "\n"
            )
            print(out, flush=True)
            return out

    def brightness(image):
        return float(
            command("magick", str(image), "-colorspace", "Gray", "-format", "%[fx:mean]", "info:")
        )

    try:
        observe("Close window", "button")
        theme("Light")
        light = screenshot("light", theme="Light", maximized=False)
        activate("Maximize window")
        observe("Restore window", "button")
        screenshot("light-maximized", theme="Light", maximized=True)
        activate("Restore window")
        observe("Maximize window", "button")
        theme("Dark")
        dark = screenshot("dark", theme="Dark")
        # Accessibility state alone would miss a frozen or blank WebKit frame.
        if brightness(light) - brightness(dark) < 0.25:
            raise RuntimeError("The installed window did not repaint from light to dark")
        activate("Maximize window")
        observe("Restore window", "button")
        screenshot("maximized", theme="Dark", maximized=True)
        activate("Restore window")
        observe("Maximize window", "button")
        screenshot("restored", theme="Dark", maximized=False)
        observe("Maximize window", "button").grab_focus()
        key("Tab")
        access.until(
            "keyboard focus on Close",
            lambda: (
                observe("Close window", "button")
                .get_state_set()
                .contains(access.Atspi.StateType.FOCUSED)
            ),
        )
        screenshot(
            "keyboard-focus-close", theme="Dark", focus="Close window", input="Tab"
        )
        sp.run([binary, "--quick-capture"], env=env, cwd=home, check=True, timeout=8)
        observe("Close", "button")
        screenshot("quick-capture", "Junban Quick Capture")
        runtime = Path(env["XDG_DATA_HOME"]) / "junban/runtime.json"
        for title in ("Junban Quick Capture", "Junban"):
            if title == "Junban":
                p = sp.Popen([binary], cwd=home, env=env, stdin=sp.DEVNULL)
                observe("Close window", "button")
            if not runtime.is_file():
                raise RuntimeError("Missing synthetic owner discovery before Ctrl+Q")
            key("ctrl+q", title)
            if p.wait(timeout=8) != 0 or runtime.exists():
                raise RuntimeError(
                    f"Focused {title} Ctrl+Q did not cleanly release owner"
                )
        (dest / "quit.json").write_text(
            json.dumps(
                {
                    **artifact,
                    "focused_main_ctrl_q": "clean exit, discovery removed",
                    "focused_capture_ctrl_q": "clean exit, discovery removed",
                },
                indent=2,
            )
            + "\n"
        )
    finally:
        p.terminate()
        try:
            p.wait(timeout=5)
        except sp.TimeoutExpired:
            p.kill()
            p.wait()


if __name__ == "__main__":
    main(*(Path(s).resolve() for s in sys.argv[1:]))

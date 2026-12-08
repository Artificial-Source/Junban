"""Screenshot the native Today list with CJK and emoji titles, using only the system's fonts."""
from __future__ import annotations

import argparse
import datetime
import json
import os
import platform
import subprocess
import tempfile
import time
from pathlib import Path

from native_package import window_observer
from smoke import evidence, wait_for

TITLES = (
    "Buy 牛奶 and 卵 for the 買い物 list",
    "회의 준비 · 会议准备 · 会議の準備",
    "Celebrate 🎉 ship ✅ plan 📅 coffee ☕",
    "Mixed: 北京 Beijing 🚄 東京 Tokyo",
)
# Families a stock desktop of each system offers for these scripts.
WANTED = {
    "Linux": ("Noto Sans CJK", "Noto Color Emoji"),
    "Darwin": ("PingFang", "Hiragino", "AppleSDGothicNeo", "Apple Color Emoji"),
    "Windows": ("msyh", "YuGoth", "malgun", "seguiemj"),
}


def system_fonts():
    """Where each script would come from, as the OS reports it."""
    system = platform.system()
    if system == "Linux":
        match = lambda pattern: subprocess.run(["fc-match", "--format=%{family[0]} (%{file})", pattern],
                                               capture_output=True, text=True, check=True).stdout
        return {pattern: match(pattern) for pattern in
                ("sans-serif:lang=zh-cn", "sans-serif:lang=ja", "sans-serif:lang=ko", "emoji")}
    roots = {"Darwin": [Path("/System/Library/Fonts"), Path("/Library/Fonts")],
             "Windows": [Path(os.environ["SystemRoot"]) / "Fonts"]}[system]
    names = sorted(p.name for root in roots if root.is_dir() for p in root.rglob("*") if p.is_file())
    return {wanted: [n for n in names if n.lower().startswith(wanted.lower().replace(" ", ""))
                     or wanted.lower() in n.lower()] for wanted in WANTED[system]}


def screenshot(path):
    system = platform.system()
    if system == "Linux":
        subprocess.run(["import", "-window", "root", path], check=True, timeout=60)
    elif system == "Darwin":
        subprocess.run(["screencapture", "-x", path], check=True, timeout=60)
    else:
        script = (
            "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; "
            "$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; "
            "$i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; "
            "$g=[System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); "
            "$i.Save($env:JUNBAN_SHOT,[System.Drawing.Imaging.ImageFormat]::Png)"
        )
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                       env={**os.environ, "JUNBAN_SHOT": str(path)}, check=True, timeout=60)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True, help="installed native executable")
    parser.add_argument("--cli", type=Path, required=True, help="junban CLI used to add the tasks")
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    result = {"system": platform.platform(), "titles": TITLES, "fonts": system_fonts(), "screenshots": {}}
    with tempfile.TemporaryDirectory(prefix="junban-native-fonts-") as temp:
        scratch = Path(temp)
        profile = scratch / "profile"
        today = datetime.date.today().isoformat()
        cli = args.cli.resolve(strict=True)
        for title in TITLES:
            subprocess.run([cli, "--data-dir", profile, "task", "add", title, "--due-date", today],
                           check=True, capture_output=True, timeout=120)
        visible = window_observer(scratch)
        for theme in ("light", "dark"):
            app = subprocess.Popen([args.binary, "--data-dir", profile, *(["--dark"] if theme == "dark" else [])])
            try:
                wait_for("native window", lambda: visible(app.pid, "Junban"), seconds=60,
                         failure_detail=lambda: app.poll())
                # The first page arrives just after the window maps.
                time.sleep(3)
                shot = args.output_dir / f"fonts-{theme}.png"
                screenshot(shot)
                result["screenshots"][theme] = shot.name
            finally:
                app.terminate()
                app.wait(timeout=30)
    evidence(args.output_dir / "fonts.json", result)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()

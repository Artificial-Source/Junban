"""Observe real capture keystrokes in a disposable installed Linux session."""

import argparse
from datetime import date, timedelta
import json, os, subprocess, sys
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("root", type=Path, help="frozen source checkout")
parser.add_argument("scratch", type=Path, help="existing output directory")
parser.add_argument("--artifact", type=Path)
parser.add_argument("--binary", type=Path)
parser.add_argument("--cli", type=Path)
parser.add_argument("--revision", help="expected source checkout SHA")
args = parser.parse_args()
root, scratch = args.root.resolve(strict=True), args.scratch.resolve(strict=True)
sys.path.insert(0, str(root / "scripts/desktop-qa"))
import access as ui
from linux import digest, installed, launch, runtime, quit_app

binary = (args.binary or scratch / "install/usr/bin/junban-desktop").resolve(strict=True)
cli = (args.cli or root / "target/release/junban").resolve(strict=True)
if args.artifact:
    artifact = args.artifact.resolve(strict=True)
else:
    (artifact,) = (root / "target/release/bundle/deb").glob("*.deb")
revision = subprocess.check_output(["git", "-C", root, "rev-parse", "HEAD"], text=True).strip()
if args.revision and args.revision != revision:
    raise ValueError("wrong source checkout revision for this capture witness")
receipt = installed(argparse.Namespace(binary=binary, artifact=artifact, revision=revision))
receipt.update(cli_sha256=digest(cli))
xdg = Path(os.environ["XDG_DATA_HOME"])
profile = xdg / "junban"
with launch(binary, ["--hidden"]) as (guard, owner):
    ui.until("desktop owner ready", lambda: runtime(xdg, owner["pid"]))
    subprocess.run(
        [cli, "--data-dir", profile, "project", "add", "shopping", "--color", "#305581"],
        check=True,
        capture_output=True,
    )

    def capture(value):
        subprocess.run([binary, "--quick-capture"], cwd=Path.home(), check=True, timeout=8)
        ui.until("Quick Capture window shown", lambda: ui.windows("Junban Quick Capture"))
        ui.observe("Task", role="entry")
        ui.type_text(value)
        ui.key("Return")
        ui.until("Quick Capture closed after save", lambda: not ui.windows("Junban Quick Capture"))
        assert not ui.windows("Junban"), "capture unexpectedly opened main"

    tomorrow = str(date.today() + timedelta(days=1))
    capture("Buy milk tomorrow at 3pm p1 #groceries +shopping every day")
    capture(r"File \daily notes every 2 weeks ~1.5h /someday deadline 2031-11-02 at 4:30 pm")
    quit_app(guard)


def read(tool):
    return json.loads(
        subprocess.check_output(
            [cli, "--data-dir", profile, "--json", "tool", "call", tool, "--input", "{}"]
        )
    )


saved = sorted(read("list_tasks")["tasks"], key=lambda t: t["title"])
catalog = read("get_catalog")
assert len(saved) == 2, saved
assert (saved[0]["title"], saved[0]["recurrence_rule"], saved[0]["priority"]) == (
    "Buy milk",
    "daily",
    1,
), saved
assert saved[0]["due_date"] == tomorrow and saved[0]["due_time"] == {
    "time": "15:00:00",
    "time_zone": "America/New_York",
}, saved
assert (
    saved[1]["title"],
    saved[1]["recurrence_rule"],
    saved[1]["estimated_minutes"],
    saved[1]["someday"],
) == ("File daily notes", "every 2 weeks", 90, True), saved
assert not saved[1].get("due_date") and saved[1]["deadline"].startswith("2031-11-02T21:30:00"), (
    saved
)
assert saved[0]["project_id"] == next(
    p["id"] for p in catalog["projects"] if p["name"] == "shopping"
)
assert saved[0]["tag_ids"] == [next(t["id"] for t in catalog["tags"] if t["name"] == "groceries")]
receipt.update(
    mechanism="installed .deb, private X11/WebKitGTK; real keyboard; matching CLI read after native Quit",
    saved=saved,
    project="shopping",
    tag="groceries",
)
(scratch / "native-capture.json").write_text(json.dumps(receipt, indent=2) + "\n")
print(json.dumps(receipt, indent=2))

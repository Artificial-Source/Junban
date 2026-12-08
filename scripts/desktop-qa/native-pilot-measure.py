"""Compare the real installed desktop and an optimized native pilot in ONE private X11 session.

Run via junban-heavy and x11-session.sh. Calibrate an OCR'd task-glyph patch before timing;
never treat a mapped window, an API reply or accessibility registration as a painted task.
"""

import argparse
import csv
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time

import gi

gi.require_version("Gdk", "3.0")
from gi.repository import Gdk
from PIL import Image, ImageChops, ImageStat

import access
import accounting
import linux

NS = time.monotonic_ns
PSS = ("Pss", "Pss_Anon", "Pss_File", "Pss_Shmem")


def command(*args, check=True):
    return sp.run(
        args, check=check, stdout=sp.PIPE, stderr=sp.DEVNULL, text=True, timeout=10
    ).stdout.strip()


def until(label, fn, timeout=20):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if value := fn():
            return value
        time.sleep(0.003)
    raise TimeoutError(label)


def window(title):
    return until(title, lambda: access.windows(title))[0]


def bounds(w):
    text = command("xwininfo", "-id", w)
    return tuple(
        int(re.search(r"(?m)^\s*" + field + r":\s*(-?\d+)", text)[1])
        for field in ("Absolute upper-left X", "Absolute upper-left Y", "Width", "Height")
    )


def shot(box):
    pixels = Gdk.pixbuf_get_from_window(Gdk.get_default_root_window(), *box)
    if not pixels:
        raise ValueError("region not on private display: " + str(box))
    return Image.frombytes(
        "RGB", (box[2], box[3]), pixels.get_pixels(), "raw", "RGB", pixels.get_rowstride()
    )


def calibrate(w, out, arm):
    box = bounds(w)
    # Scope OCR to the client, then match the word to the first real visible task from AT-SPI.
    task = (
        access.observe("Complete task: ", prefix=True, onscreen=False)
        .get_name()
        .removeprefix("Complete task: ")
    )
    image = shot(box)
    image.save(out / f"{arm}-reference.png")
    data = io.BytesIO()
    image.save(data, format="PNG")
    tsv = sp.run(
        ["tesseract", "stdin", "stdout", "--psm", "6", "tsv"],
        input=data.getvalue(),
        stdout=sp.PIPE,
        stderr=sp.DEVNULL,
        timeout=20,
        check=True,
    ).stdout.decode()
    words = list(csv.DictReader(io.StringIO(tsv), delimiter="\t"))
    labels = {x.casefold().strip(".,;:") for x in task.split() if len(x) >= 3}
    lines = {}
    for word in words:
        if int(word["left"]) <= 230 or int(word["top"]) <= 85:
            continue
        if word["text"].casefold().strip(".,;:") not in labels:
            continue
        key = tuple(word[k] for k in ("block_num", "par_num", "line_num"))
        lines.setdefault(key, []).append(word)
    for line in lines.values():
        if len({w["text"] for w in line}) < min(2, len(labels)):
            continue
        # Same OCR line, not same word-top: capitals and ascenders have different bounds.
        x, y = min(int(w["left"]) for w in line), min(int(w["top"]) for w in line)
        right = max(int(w["left"]) + int(w["width"]) for w in line)
        bottom = max(int(w["top"]) + int(w["height"]) for w in line)
        patch = image.crop((x, y, right, bottom))
        low, high = patch.convert("L").getextrema()
        if high - low > 50:
            patch.save(out / f"{arm}-glyph.png")
            return {
                "title": task,
                "glyph": " ".join(w["text"] for w in line),
                "relative": [x, y, right - x, bottom - y],
            }
    raise RuntimeError(f"No independently legible task glyph for {task!r}")


def painted(w, calibration, reference):
    x, y, _, _ = bounds(w)
    dx, dy, width, height = calibration["relative"]
    box = (x + dx, y + dy, width, height)
    largest_gap = 0
    previous = NS()

    def observed():
        nonlocal previous, largest_gap
        im = shot(box)
        now = NS()
        largest_gap = max(largest_gap, now - previous)
        previous = now
        return now if max(ImageStat.Stat(ImageChops.difference(im, reference)).mean) < 1 else None

    return until("calibrated task paint", observed, 60), largest_gap / 1e6


def memory(root, owner, arm):
    for _ in range(8):
        inv = accounting.inventory(root)
        try:
            procs = []
            for pid, (ppid, start, _) in inv.items():
                proc = Path("/proc") / str(pid)
                text = (proc / "smaps_rollup").read_text()
                procs.append(
                    {
                        "pid": pid,
                        "ppid": ppid,
                        "start": start,
                        "exe": (proc / "exe").readlink().name,
                        "bytes": {
                            k: int(re.search(r"(?m)^" + k + r":\s+(\d+) kB$", text)[1]) * 1024
                            for k in PSS
                        },
                    }
                )
        except (FileNotFoundError, ProcessLookupError):
            continue
        if inv == accounting.inventory(root) and owner in inv:
            if arm == "desktop" and not {"WebKitWebProcess", "WebKitNetworkProcess"} <= {
                p["exe"] for p in procs
            }:
                raise RuntimeError("incomplete WebKit product tree")
            return {
                "bytes": {k: sum(p["bytes"][k] for p in procs) for k in PSS},
                "processes": procs,
            }
    raise RuntimeError("unstable product PSS inventory")


def ticks(root):
    # Include zombies, plus waited-for children (utime/stime/cutime/cstime). The dedicated
    # subreaper itself is instrumentation; only its waited-for child time belongs to the arm.
    def snap():
        table = {}
        for path in Path("/proc").glob("[0-9]*/stat"):
            try:
                f = path.read_text().rsplit(")", 1)[1].split()
            except (FileNotFoundError, ProcessLookupError):
                continue
            table[int(path.parent.name)] = (int(f[1]), int(f[19]), [int(n) for n in f[11:15]])
        procs = accounting.descendants(root, {k: v[0] for k, v in table.items()})
        return (
            {pid: table[pid][0:2] for pid in procs},
            sum(sum(table[pid][2]) for pid in procs) + sum(table[root][2][2:]),
        )

    for _ in range(5):
        a, _ = snap()
        b, t = snap()
        if a == b:
            return t
    raise RuntimeError("unstable CPU inventory")


def editor_text(title):
    # Search only the capture frame, not every row in the background Today window.
    from gi.repository import Atspi, GLib

    while GLib.MainContext.default().pending():
        GLib.MainContext.default().iteration(False)

    def children(node):
        return [
            child
            for i in range(node.get_child_count())
            if (child := node.get_child_at_index(i)) is not None
        ]

    try:
        for app in children(Atspi.get_desktop(0)):
            for frame in children(app):
                if frame.get_name() != title:
                    continue
                todo = [frame]
                while todo:
                    node = todo.pop()
                    if node.get_name() == "Task" and node.get_text_iface():
                        return Atspi.Text.get_text(node, 0, -1)
                    todo.extend(children(node))
    except GLib.Error:  # A defunct window from the last activation.
        return None


def typeable(arm, index, owner, hold):
    # A different foreground window proves this is the OS shortcut, not a key in Junban.
    with sp.Popen(
        ["xmessage", "-title", "Shortcut origin", "-geometry", "200x70+10+10", "Other application"],
        stdout=sp.DEVNULL,
        stderr=sp.DEVNULL,
    ) as other:
        try:
            origin = window("Shortcut origin")
            command("xdotool", "windowactivate", "--sync", origin)
            assert command("xdotool", "getactivewindow") == origin
            start = NS()
            command("xdotool", "key", "--delay", "0", "ctrl+shift+space")
            title = "Junban Quick Capture" if arm == "desktop" else "Quick Capture"
            capture = window(title)
            until("capture foreground", lambda: command("xdotool", "getactivewindow") == capture)
            sent = NS()
            command("xdotool", "key", "--delay", "0", "a")
            try:
                acknowledged = until(
                    "capture accepted first key",
                    lambda: NS() if editor_text(title) == "a" else None,
                    4,
                )
            finally:
                if hold:
                    hold(sent)
            assert int(command("xdotool", "getwindowpid", capture)) == owner, (
                "capture belongs to a different application process"
            )
            result = {
                "index": index,
                "key_sent_ms": (sent - start) / 1e6,
                "accepted_ms": (acknowledged - start) / 1e6,
                "capture_xid": capture,
                "owner_pid": owner,
            }
            command("xdotool", "key", "--delay", "0", "ctrl+a", "BackSpace", "Escape")
            until(
                "capture withdrawn",
                lambda: (
                    not access.windows(
                        "Junban Quick Capture" if arm == "desktop" else "Quick Capture"
                    )
                ),
            )
            return result
        finally:
            other.terminate()


def measure(a):
    assert (
        os.environ.get("JUNBAN_QA_HOME") == str(Path.home())
        and os.environ.get("GDK_BACKEND") == "x11"
        and not os.environ.get("WAYLAND_DISPLAY")
        and not os.environ.get("WAYLAND_SOCKET")
    )
    assert Path.home().joinpath("tray-ready").is_file() and os.environ["DISPLAY"].startswith(":")
    assert not any(
        os.environ.get(k) for k in ("JUNBAN_DATA_DIR", "JUNBAN_CREDENTIAL_FILE", "JUNBAN_SERVER")
    )
    a.output.mkdir(parents=True, exist_ok=True)
    product = linux.installed(
        argparse.Namespace(binary=a.desktop, artifact=a.deb, revision=a.baseline_revision)
    )
    hashes = {"native": linux.digest(a.native), "desktop": product["binary_sha256"]}
    seed = a.profile / "junban.sqlite3"
    seed_hash = linux.digest(seed)
    if seed_hash != a.profile_hash:
        raise ValueError("seed hash changed")
    report = {
        "reference": product,
        "binary_sha256": hashes,
        "profile_sha256": seed_hash,
        "calibration": {},
        "samples": [],
        "mode": a.mode,
    }
    save = lambda: (a.output / f"{a.mode}.json").write_text(json.dumps(report, indent=2) + "\n")
    # No previous window or persistent XDG application cache is carried into a launch.
    calibration = {}
    reference = {}
    measure_windows = a.mode in ("launch", "capture")
    for i in range(a.start, a.start + a.pairs + int(measure_windows)):
        for arm, binary in [("desktop", a.desktop), ("native", a.native)]:
            assert linux.digest(binary) == hashes[arm]
            with tempfile.TemporaryDirectory(dir=os.environ["TMPDIR"]) as directory:
                profile = Path(directory) / "profile"
                shutil.copytree(a.profile, profile / "data/junban")
                assert linux.digest(profile / "data/junban/junban.sqlite3") == seed_hash
                # Shell preferences use XDG_CONFIG_HOME as well as the profile.
                old_config = os.environ["XDG_CONFIG_HOME"]
                os.environ["XDG_CONFIG_HOME"] = str(profile / "config")
                try:
                    # The pilot refuses to guess a profile; the installed desktop reads XDG_DATA_HOME.
                    args = ("--data-dir", profile / "data/junban") if arm == "native" else ()
                    with linux.launch(binary, args, profile=profile) as (guard, receipt):
                        w = window("Junban")
                        pid = receipt["pid"]
                        start = receipt["spawn_ns"]
                        if measure_windows and arm not in calibration:
                            time.sleep(2)
                            calibration[arm] = calibrate(w, a.output, arm)
                            reference[arm] = Image.open(a.output / f"{arm}-glyph.png").convert(
                                "RGB"
                            )
                            report["calibration"][arm] = calibration[arm]
                            save()
                            continue
                        sample = {
                            "arm": arm,
                            "launch": i,
                            "sha256": hashes[arm],
                            "pid": pid,
                            "display": os.environ["DISPLAY"],
                            "bounds": bounds(w),
                        }
                        if measure_windows:
                            seen, gap = painted(w, calibration[arm], reference[arm])
                            sample.update(
                                task_paint_ms=(seen - start) / 1e6, max_pixel_poll_gap_ms=gap
                            )
                            access.observe(
                                "Complete task: " + calibration[arm]["title"], onscreen=False
                            )
                            assert linux.runtime(profile / "data", pid)
                            time.sleep(max(0, 10 - (NS() - seen) / 1e9))
                            sample["main"] = memory(guard.pid, pid, arm)

                            def both(foreground_ns):
                                # A lost first key can take four seconds to prove. Never
                                # give that arm four extra seconds of memory settling.
                                time.sleep(max(0, 10 - (NS() - foreground_ns) / 1e9))
                                sample["capture_snapshot_start_ms"] = (NS() - foreground_ns) / 1e6
                                sample["capture"] = memory(guard.pid, pid, arm)
                                sample["capture_snapshot_end_ms"] = (NS() - foreground_ns) / 1e6

                            sample["activations"] = []
                            for j in range(4 if a.mode == "launch" else 1):
                                try:
                                    attempt = typeable(arm, j, pid, both if j == 0 else None)
                                except TimeoutError as error:
                                    attempt = {"index": j, "failed": str(error)}
                                    # Do not drop the trial or score a lost key as successful.
                                    if access.windows(
                                        "Junban Quick Capture"
                                        if arm == "desktop"
                                        else "Quick Capture"
                                    ):
                                        command(
                                            "xdotool",
                                            "key",
                                            "--delay",
                                            "0",
                                            "ctrl+a",
                                            "BackSpace",
                                            "Escape",
                                        )
                                sample["activations"].append(attempt)
                        else:
                            access.observe("Complete task: ", prefix=True, onscreen=False)
                            assert linux.runtime(profile / "data", pid)
                            if a.mode == "idle":
                                time.sleep(10)
                                before = ticks(guard.pid)
                                t0 = NS()
                                time.sleep(600)
                                t1 = NS()
                                after = ticks(guard.pid)
                                sample.update(
                                    ticks=[before, after],
                                    hz=os.sysconf("SC_CLK_TCK"),
                                    elapsed_s=(t1 - t0) / 1e9,
                                    cpu_s=(after - before) / os.sysconf("SC_CLK_TCK"),
                                )
                            else:
                                from native_pilot_scroll import scroll

                                sample["scroll"] = scroll(w, guard.pid, ticks)
                        report["samples"].append(sample)
                        save()
                        print(arm, i, a.mode, "ok", flush=True)
                finally:
                    os.environ["XDG_CONFIG_HOME"] = old_config
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("desktop", "native", "deb", "profile", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--profile-hash", required=True)
    parser.add_argument("--baseline-revision", required=True)
    parser.add_argument("--mode", choices=("launch", "capture", "idle", "scroll"), required=True)
    parser.add_argument("--pairs", type=int, default=5)
    parser.add_argument("--start", type=int, default=0)
    measure(parser.parse_args())

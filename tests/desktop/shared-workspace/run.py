"""Check one task across installed Linux clients. Run under scripts/desktop-qa/x11-session.sh."""
import argparse
import errno
import fcntl
import json
import os
import socket
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

from mcp_session import FINAL_TITLE, NOTE, TITLE, cli, require

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path[:0] = [str(ROOT / "scripts/desktop-package"), str(ROOT / "scripts/desktop-qa")]
import access
import linux
from smoke import Owner, evidence, hosted_browser


def lock_holders(profile):
    lock = (profile / "profile.lock").stat()
    key = f"{os.major(lock.st_dev):02x}:{os.minor(lock.st_dev):02x}:{lock.st_ino}"
    # /proc/locks names the PID owning the flock, not merely a process
    # that has the file open. Ignore waiters (marked "->").
    with open("/proc/locks", encoding="ascii") as locks:
        return [int(parts[4]) for line in locks if (parts := line.split())[1] == "FLOCK"
                and parts[3] == "WRITE" and parts[5] == key]


def checkpoint(owner, expected, epoch):
    record = json.loads((owner.profile / "runtime.json").read_bytes())
    require((record["pid"], record["instance_id"]) == (owner.pid, owner.instance), "profile changed owner")
    require(lock_holders(owner.profile) == [owner.pid], "installed desktop is not the sole profile lock holder")
    state = owner.request("GET", "/api/v1/sync-state")
    require(state["event_epoch"] == epoch and state["revision"] == expected,
            f"expected workspace revision {expected}, observed {state['revision']} (or epoch changed)")
    return state["revision"]


def quit_owner(owner):
    # Check both sides of Quit: no orphan owner can retain this profile or listener.
    with (owner.profile / "profile.lock").open("rb") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            pass
        else:
            raise RuntimeError("profile was not exclusively owned before Quit")
        linux.quit_app(owner.process)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(not (owner.profile / "runtime.json").exists(), "Quit left an owner record")
        address = urlsplit(owner.origin)
        with socket.socket() as probe:
            probe.settimeout(2)
            require(probe.connect_ex((address.hostname, address.port)) == errno.ECONNREFUSED,
                    "Quit did not close the owner's listener")
    return {"pid": owner.pid, "instance": owner.instance, "exit": owner.process.returncode,
            "released_lock_and_listener": True}


def completed(browser, task_id, revision):
    seen = json.loads(browser.stdout.readline())
    require(seen == {"completed": task_id, "revision": revision},
            "hosted browser did not open the original task at its completed revision")
    require(browser.wait(timeout=10) == 0 and not browser.stdout.read(), "hosted browser did not exit cleanly")
    return seen


def completed_state(owner, task_id, revision):
    page = owner.request("GET", "/api/v1/tasks?status=completed")
    require([task["id"] for task in page["tasks"]] == [task_id] and not page.get("next_cursor"),
            "completion history does not contain exactly the original task")
    task = page["tasks"][0]
    require((task["title"], task["description"], task["status"], task["revision"]) ==
            (FINAL_TITLE, NOTE, "completed", revision), "completed task lost an edit or has the wrong revision")


def exercise(args, work, report):
    profile = work / "data/junban"
    with Owner(args.binary, profile, work) as owner:
        state = owner.request("GET", "/api/v1/sync-state")
        base, epoch = state["revision"], state["event_epoch"]
        revisions = report["revisions"] = {"initial": base}
        with hosted_browser(owner, hostedTitle=TITLE, completedTitle=FINAL_TITLE) as browser:
            task_id = str(UUID(json.loads(browser.stdout.readline())["taskId"]))
            report["task_id"] = task_id
            revisions["browser"] = checkpoint(owner, base + 1, epoch)
            edited = cli(args.cli, profile, "task", "edit", task_id, "--description", NOTE)
            event = edited["event"]
            require(event["primary"]["id"] == task_id and event["revision"] == base + 2,
                    "CLI edit returned the wrong task or revision")
            revisions["cli"] = checkpoint(owner, base + 2, epoch)
            replay = owner.request("PATCH", f"/api/v1/tasks/{task_id}", {"description": NOTE},
                                   operation_id=str(UUID(event["operation_id"])))
            require(replay == edited, "same-key replay did not return the CLI's original receipt")
            revisions["replay"] = checkpoint(owner, base + 2, epoch)

            options = dict(cli=str(args.cli), mcp=str(args.mcp), task_id=task_id, origin=owner.origin,
                           revision=base + 2, profile=str(profile))
            # The system Python has GTK/AT-SPI; the external SDK's interpreter need not.
            peer = subprocess.run([args.sdk_python, "-B", HERE / "mcp_session.py"], cwd=work,
                                  input=json.dumps(options), text=True, stdout=subprocess.PIPE, timeout=60, check=True)
            report["mcp"] = json.loads(peer.stdout)
            revisions["after_revocation"] = checkpoint(owner, base + 3, epoch)
            window = access.until("installed GTK main window", lambda: access.main_window(owner.pid))
            access.out("xdotool", "windowactivate", "--sync", window)
            access.click("Complete task: " + FINAL_TITLE, role="button")
            report["live_browser"] = completed(browser, task_id, base + 4)
            revisions["gtk"] = checkpoint(owner, base + 4, epoch)
            completed_state(owner, task_id, base + 4)
        report["quit"] = quit_owner(owner)

    with Owner(args.binary, profile, work) as owner:
        require(owner.instance != report["quit"]["instance"], "desktop restart did not reacquire the workspace")
        with hosted_browser(owner, restoredId=task_id, completedTitle=FINAL_TITLE) as browser:
            report["restarted_browser"] = completed(browser, task_id, base + 4)
        revisions["restart"] = checkpoint(owner, base + 4, epoch)
        completed_state(owner, task_id, base + 4)
        report["quit_after_restart"] = quit_owner(owner)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("artifact", "binary", "cli", "mcp", "sdk-python", "output"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--revision", required=True, help="source SHA of the matched build")
    for name in ("cli", "mcp"):
        parser.add_argument("--" + name + "-sha256", required=True, help="digest from the matched release build")
    args = parser.parse_args()
    require(os.environ.get("JUNBAN_QA_HOME") == str(Path.home()), "requires a private X11 QA session")
    require(args.sdk_python.is_absolute(), "pass the absolute Python executable from the QA SDK environment")
    report = {"status": "failed"}
    try:
        args.binary = args.binary.resolve(strict=True)
        report["installed_desktop"] = linux.installed(args)
        for name in ("cli", "mcp"):
            binary = getattr(args, name).resolve(strict=True)
            require(not binary.is_relative_to(ROOT) and "target" not in binary.parts,
                    f"pass the installed {name}, not a checkout/build target")
            digest = linux.digest(binary)
            require(digest == getattr(args, name + "_sha256"), f"installed {name} differs from matched build")
            setattr(args, name, binary)
            report[name + "_binary"] = {"path": str(binary), "sha256": digest}
        with tempfile.TemporaryDirectory(prefix="shared-workspace-") as directory:
            exercise(args, Path(directory).resolve(), report)
        report["status"] = "passed"
    finally:
        evidence(args.output, report)


if __name__ == "__main__":
    main()

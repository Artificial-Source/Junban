"""Exercise one release deb under a private dpkg root; never chmod a system install.

Run under junban-heavy and desktop-qa/x11-session.sh; pass --private-parent
"$HOME" from outside that wrapper for an install with protected ancestors.
The installed desktop's public API checks activation and data, not UI input.
"""
import argparse
import contextlib
import ctypes
import hashlib
import json
import os
from pathlib import Path
import select
import stat
import subprocess
import sys
import tempfile


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def sha256(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def permissions(path):
    metadata = path.lstat()
    return {"uid": metadata.st_uid, "gid": metadata.st_gid,
            "mode": oct(stat.S_IMODE(metadata.st_mode)), "acl": command("getfacl", "-cne", "--", path)}


@contextlib.contextmanager
def watch_opens(path):
    """An exec opens its backing file. Unlike a PID sample, this also sees short-lived opens."""
    libc = ctypes.CDLL(None, use_errno=True)
    init = libc.inotify_init1
    init.argtypes = [ctypes.c_int]
    watch = libc.inotify_add_watch
    watch.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_uint32]
    fd = init(os.O_CLOEXEC | os.O_NONBLOCK)
    if fd < 0:
        raise OSError(ctypes.get_errno(), "cannot initialize inotify")
    try:
        # IN_OPEN | IN_DELETE_SELF | IN_MOVE_SELF; overflow/lost watches are
        # readable too and therefore never become false evidence of no opens.
        if watch(fd, os.fsencode(path), 0x20 | 0x400 | 0x800) < 0:
            raise OSError(ctypes.get_errno(), "cannot watch installed sibling")
        yield lambda: bool(select.select([fd], [], [], 0)[0])
    finally:
        os.close(fd)


def install(artifact, root):
    db = root / "var/lib/dpkg"
    db.mkdir(parents=True)
    (db / "status").touch()
    # Dependencies are provided by the actual runner; only the package DB and
    # installed files live in the private root. Do not run chrootless scripts.
    command("dpkg", f"--root={root}", f"--log={root / 'dpkg.log'}", "--force-not-root", "--force-depends",
            "--no-triggers", "--install", artifact)
    package = command("dpkg-deb", "--field", artifact, "Package")
    if command("dpkg-query", f"--admindir={db}", "--show", "--showformat=${Status}", package) != "install ok installed":
        raise RuntimeError("private dpkg installation was not configured")
    host = root / "usr/bin/junban-plugin-host"
    bins = [p for p in host.parent.iterdir() if p.is_file() and p != host]
    if len(bins) != 1 or not host.is_file():
        raise RuntimeError("expected exactly the desktop binary and its installed sibling")
    return bins[0], host


def exercise(args, smoke, work, record):
    root, profile, cwd = work / "install", work / "data/junban", work / "outside-checkout"
    binary, host = install(args.artifact, root)
    record.update({"binary_sha256": sha256(binary), "sibling_sha256": sha256(host),
              "installation": "dpkg --root, current UID, host system libraries; not system-wide",
              "secure_permissions": {label: permissions(p) for label, p in [
                  ("desktop", binary), ("sibling", host),
                  *((f"sibling_parent_{depth}", parent) for depth, parent in enumerate(host.parents)),
              ]},
              "native_input": False, "stop": "abrupt native parent termination between runs"})
    fields = ("desired_enabled", "package_generation", "package_sha256", "granted_permissions", "failure_count", "last_error_code")
    title = "Task from restricted installation"
    directory = host.parent
    original = stat.S_IMODE(directory.stat().st_mode)
    with smoke.Owner(binary, profile, cwd) as owner:
        idle = smoke.capture_tree(owner.pid, host, 0)
        record["secure_idle"] = {"owner_pid": owner.pid, "processes": [p["name"] for p in idle["tree"]], "sibling_pids": []}
        with watch_opens(host) as opened:
            record["activation"] = smoke.activate(owner)
            if not opened():
                raise RuntimeError("positive control did not observe an open of the installed host")
        active = smoke.capture_tree(owner.pid, host, 1)
        old_host = active["sibling_pids"][0]
        record["secure_host_pid"] = old_host
        healthy = owner.request("GET", smoke.PLUGIN_API)
        # After a healthy boot, stop the real guest, change the directory and
        # request a new activation without restarting the desktop. Inspect the
        # persisted grant, not just the HTTP status of the failed launch.
        owner.request("POST", smoke.PLUGIN_API + "/disable")
        smoke.capture_tree(owner.pid, host, 0)
        directory.chmod(original | stat.S_IWGRP)
        try:
            with watch_opens(host) as opened:
                denied = owner.request("POST", smoke.PLUGIN_API + "/enable", status=503)
                still_enabled = owner.request("GET", smoke.PLUGIN_API)
                if any(still_enabled[k] != healthy[k] for k in fields) or opened():
                    raise RuntimeError("live trust loss opened a sibling or lost the enabled configuration")
                record["live_launch_rejection"] = {"code": denied["error"]["code"], "host_opened": False,
                                                  "sibling_pids": smoke.capture_tree(owner.pid, host, 0)["sibling_pids"]}
        finally:
            directory.chmod(original)
    smoke.wait_for("secure sibling exit", lambda: old_host not in smoke.process_table())

    # Only this new installation, below a mode-0700 test directory, is ever
    # weakened. No content substitution or alternate executable is involved.
    directory.chmod(original | stat.S_IWGRP)
    try:
        record["weak_sibling_directory"] = permissions(directory)
        with watch_opens(host) as opened:
            with smoke.Owner(binary, profile, cwd) as owner:
                blocked = owner.request("GET", smoke.PLUGIN_API, status=503)
                code = blocked["error"]["code"]
                if code != "plugin_installation_untrusted":
                    raise RuntimeError(f"unexpected plugin denial: {code}")
                task = smoke.add_task(owner, title)
                smoke.task_preserved(owner, task, title)
                exported = owner.request("GET", "/api/v1/exports/tasks?format=json")
                if isinstance(exported, bytes):
                    exported = json.loads(exported)
                if exported["format"] != "junban_tasks" or [t["title"] for t in exported["tasks"]].count(title) != 1:
                    raise RuntimeError("weak installation did not export the acknowledged task")
                record["weak_host_pids"] = smoke.capture_tree(owner.pid, host, 0)["sibling_pids"]
            if opened():
                raise RuntimeError("weak run opened or replaced the previously activated host")
        record["weak"] = {"api_denial": code, "host_opened": False, "task_created_and_exported": True}
    finally:
        directory.chmod(original)

    # Keep execute for other users. Only an effective-identity check detects
    # that this installer owner cannot actually start the otherwise secure host.
    original_host_mode = stat.S_IMODE(host.stat().st_mode)
    host.chmod((original_host_mode & ~stat.S_IXUSR) | stat.S_IXOTH)
    try:
        if os.access(host, os.X_OK, effective_ids=True):
            raise RuntimeError("effective-execute fixture requires a non-elevated install owner")
        record["execute_denied_sibling"] = permissions(host)
        with watch_opens(host) as opened:
            with smoke.Owner(binary, profile, cwd) as owner:
                denial = owner.request("GET", smoke.PLUGIN_API, status=503)["error"]["code"]
                if denial != "plugin_installation_untrusted":
                    raise RuntimeError(f"unexpected execute denial: {denial}")
                smoke.task_preserved(owner, task, title)
                pids = smoke.capture_tree(owner.pid, host, 0)["sibling_pids"]
            if opened():
                raise RuntimeError("execute-denied run opened or replaced the host")
            record["execute_denied"] = {"api_denial": denial, "host_opened": False, "sibling_pids": pids}
    finally:
        host.chmod(original_host_mode)

    with smoke.Owner(binary, profile, cwd) as owner:
        record["repaired_activation"] = smoke.handshake(owner)  # without regranting or enabling
        repaired = owner.request("GET", smoke.PLUGIN_API)
        if any(repaired[key] != healthy[key] for key in fields):
            raise RuntimeError("plugin configuration changed during disabled placement")
        smoke.task_preserved(owner, task, title)
        record["restored_config_fields"] = list(fields)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifact", type=Path, required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--private-parent", type=Path, required=True, help="trusted parent of new private dpkg fixture, outside the checkout")
    parser.add_argument("--package-scripts", type=Path, default=Path(__file__).resolve().parents[5] / "scripts/desktop-package")
    args = parser.parse_args()
    if os.environ.get("JUNBAN_QA_HOME") != str(Path.home()) or not (Path.home() / "tray-ready").is_file():
        parser.error("launch with desktop-qa/x11-session.sh, never the user's live profile or bus")
    sys.path.insert(0, str(args.package_scripts.resolve(strict=True)))
    import smoke
    args.artifact = args.artifact.resolve(strict=True)
    # Mode is part of the test. Don't inherit the developer's permissive umask.
    os.umask(0o022)
    record = {"revision": args.revision, "artifact_sha256": sha256(args.artifact), "verdict": "failed"}
    try:
        with tempfile.TemporaryDirectory(prefix=".junban-trust-", dir=args.private_parent.resolve(strict=True)) as work:
            exercise(args, smoke, Path(work), record)
        record["verdict"] = "passed"
    except Exception as error:
        record["error"] = f"{type(error).__name__}: {error}"
        raise
    finally:
        smoke.evidence(args.output, record)


if __name__ == "__main__":
    main()

"""Prove an installed native package updates itself to a signed newer build and refuses bad offers.

Both builds trust a throwaway key that exists only for this run. The feed is local and private.
"""
from __future__ import annotations

import argparse
import dataclasses
import json
import os
import signal
import subprocess
import tempfile
from pathlib import Path

from feed import Feed, Offer
from install import ROOT, TARGETS, expanded
from native_package import (BINARY, install_package, installed_main, one, package, uninstall, update_payload,
                            window_observer)
from scan import hash_file
from smoke import evidence, process_table, wait_for

A = "0.1.90"
B = "0.1.91"
UNCHANGED = "Download or signature verification failed"


def signer(*args):
    return subprocess.run(["cargo", "run", "--quiet", "--locked", "--release", "-p", BINARY,
                           "--example", "sign-update", "--", *map(str, args)],
                          cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()


def packaged_hash(target, installer, scratch):
    scratch.mkdir(parents=True, exist_ok=True)
    with expanded(installer, TARGETS[target][1], scratch) as (source, _):
        name = installed_main(TARGETS[target][1]).name
        return hash_file(one((p for p in source.rglob(name) if p.is_file()), "packaged executable"))


def version(main):
    output = subprocess.run([main, "--version"], check=True, capture_output=True, text=True, timeout=30)
    return output.stdout.split()[-1]


def refused(main, before, feed, offer, message, profile):
    """An offer that must leave the installed build exactly as it was."""
    feed.set(offer)
    result = subprocess.run([main, "--update", "--data-dir", profile], capture_output=True, text=True, timeout=300)
    if result.returncode == 0 or message not in result.stderr:
        raise RuntimeError(f"bad offer was not refused: {result.returncode} {result.stderr.strip()}")
    if hash_file(main) != before or version(main) != A:
        raise RuntimeError("a refused offer changed the installed build")
    return {"request_paths": feed.hits(), "message": result.stderr.strip(), "installed_unchanged": True}


def relaunched(main, updater):
    """The process now running the installed executable, after the updater handed over to it."""
    for entry in process_table().values():
        path = entry["path"]
        if path and os.path.normcase(path) == os.path.normcase(str(main)) and entry["pid"] != updater.pid:
            return entry["pid"]
    # Linux replaces the updater's own image, so its PID carries on as the new build.
    return updater.pid if os.name != "nt" and updater.poll() is None else None


def run(target, work, result):
    kind = TARGETS[target][1]
    main = installed_main(kind)
    if main.exists():
        uninstall(kind)
    key = work / "update.key"
    public_key = signer("generate", key)
    with Feed().running() as feed:
        old = package(target, work / "a", version=A, endpoint=feed.endpoint, public_key=public_key)
        new = package(target, work / "b", version=B, endpoint=feed.endpoint, public_key=public_key)
        payload = update_payload(target, new)
        signer("sign", key, B, payload)
        key.unlink()
        offer = Offer(B, payload, Path(f"{payload}.sig").read_text(encoding="utf-8").strip())
        expected = packaged_hash(target, new, work / "expanded-b")
        receipt = install_package(target, old)
        before = receipt["binary_info"][main.name]["sha256"]
        if version(main) != A:
            raise RuntimeError("version A did not install")
        result.update(version_a=A, version_b=B, a_installer_sha256=receipt["package"]["sha256"],
                      b_installer_sha256=hash_file(new), signed_payload=payload.name,
                      signed_payload_sha256=hash_file(payload), installed_a_sha256=before,
                      expected_b_sha256=expected)
        profile = work / "profile"
        cases = result["cases"]
        cases["no_update"] = {"request_paths": None}
        feed.set(dataclasses.replace(offer, fault="no_update"))
        quiet = subprocess.run([main, "--update", "--data-dir", profile], capture_output=True, text=True,
                               timeout=120, check=True)
        if "No update is available." not in quiet.stdout or hash_file(main) != before:
            raise RuntimeError("an empty feed changed the installed build")
        cases["no_update"]["request_paths"] = feed.hits()
        cases["tampered_download"] = refused(main, before, feed, dataclasses.replace(offer, fault="bad_signature"),
                                             UNCHANGED, profile)
        cases["signature_for_another_version"] = refused(main, before, feed,
                                                         dataclasses.replace(offer, version="0.1.92"), UNCHANGED,
                                                         profile)
        feed.set(offer)
        visible = window_observer(work)
        updater = subprocess.Popen([main, "--update", "--data-dir", profile],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        pid = None
        try:
            wait_for("installed build B", lambda: hash_file(main) == expected if main.exists() else False,
                     seconds=300, failure_detail=lambda: updater.poll())
            pid = wait_for("relaunched Junban", lambda: relaunched(main, updater), seconds=60)
            wait_for("relaunched Junban window", lambda: visible(pid, "Junban"), seconds=60)
            if version(main) != B:
                raise RuntimeError("the installed executable does not report version B")
            cases["valid_upgrade"] = {"request_paths": feed.hits(), "installed_sha256": expected,
                                      "relaunched_pid": pid, "window_visible": True, "version": B}
        finally:
            for running in {pid, updater.pid} - {None}:
                if running in process_table():
                    os.kill(running, signal.SIGTERM)
            if updater.poll() is None:
                updater.wait(timeout=30)
            result["updater_stderr"] = updater.stderr.read().decode(errors="replace").strip()
        if feed.hits() != ["/update", "/artifact"]:
            raise RuntimeError(f"unexpected requests {feed.hits()}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, choices=TARGETS)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        parser.error("signed update trials replace installed packages and require a disposable GitHub-hosted VM")
    result = {"target": args.target, "cases": {}, "status": "failed"}
    try:
        with tempfile.TemporaryDirectory(prefix="junban-native-update-", dir=os.environ["RUNNER_TEMP"]) as temp:
            run(args.target, Path(temp), result)
        result["status"] = "passed"
    finally:
        evidence(args.output, result)
        print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()

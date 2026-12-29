"""Build and exercise CI-only signed updates through the installed About screen."""
from __future__ import annotations

import argparse
import base64
import contextlib
import dataclasses
import json
import os
import platform
import re
import shutil
import signal
import subprocess
import tempfile
import threading
from pathlib import Path

from feed import Feed, Offer
from install import ROOT, TARGETS, one, validate
from native_ui import HostedUiUnavailable, NativeUi
from scan import Scanner, asset_manifest, command, hash_file
from smoke import Owner, activate, add_task, capture_tree, default_profile, evidence, handshake, process_table, task_preserved, wait_for

TAURI = ROOT / "node_modules/@tauri-apps/cli/tauri.js"
A = "0.1.90"
B = "0.1.91"
TITLE = "Installed updater persistence check"
# Enabled plugin panels can push Settings below the fold; Search stays at the top of the workspace.
WORKSPACE_MARKER = "Search"
RESTART_ACTION = "Restart Junban"
DOWNLOAD_FAILURE = "Download or signature verification failed."


def tauri(*args, env=None, quiet=False):
    # Keys are passed as file paths via environment, never as command arguments.
    # In particular, suppress generation's stdout even when saving to a file.
    subprocess.run(["node", TAURI, *args], cwd=ROOT, env=env, check=True,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL if quiet else None)


def clean_signing_env():
    return {name: value for name, value in os.environ.items()
            if not name.startswith(("TAURI_SIGNING_", "TAURI_PRIVATE_KEY", "APPLE_"))}


def signer(directory):
    directory.mkdir(mode=0o700)
    key = directory / "update.key"
    tauri("signer", "generate", "--ci", "--write-keys", key, env=clean_signing_env(), quiet=True)
    if os.name != "nt":
        key.chmod(0o600)
    return key


def overlay(endpoint, public_key, version):
    return {"version": version, "bundle": {"createUpdaterArtifacts": True}, "plugins": {"updater": {
        "pubkey": public_key, "endpoints": [endpoint], "requireSignedVersion": True,
        "dangerousInsecureTransportProtocol": True, "windows": {"installMode": "passive"},
    }}}


def build_version(directory, bundles, kind, version, feed, key):
    directory.mkdir()
    config = directory / "update-overlay.json"
    public_key = key.with_suffix(".key.pub").read_text(encoding="utf-8").strip()
    config.write_text(json.dumps(overlay(feed.endpoint, public_key, version)), encoding="utf-8")
    signed_env = {**clean_signing_env(), "TAURI_SIGNING_PRIVATE_KEY": str(key), "TAURI_SIGNING_PRIVATE_KEY_PASSWORD": ""}
    formats = "dmg,app" if kind == "dmg" else kind
    tauri("build", "--ci", "--config", config, "--bundles", formats, "--", "--locked", env=signed_env)
    pattern = {"deb": f"deb/*_{version}_*.deb", "dmg": f"dmg/*_{version}_*.dmg", "nsis": f"nsis/*_{version}_*-setup.exe"}[kind]
    package = one(bundles.glob(pattern), f"CI {version} {kind}")
    payload = package if kind != "dmg" else one((bundles / "macos").glob("*.app.tar.gz"), "macOS updater tarball")
    if kind == "dmg":
        with payload.open("rb") as source:
            Scanner().inspect(source, payload.name, 0, payload)
    result = directory / package.name
    shutil.copy2(package, result)
    if kind != "dmg":
        download = result
    else:
        download = directory / payload.name
        shutil.copy2(payload, download)
    signature = signed_version(payload, version)
    return result, Offer(version, download, signature)


def signed_version(artifact, version):
    signature = Path(str(artifact) + ".sig").read_text(encoding="utf-8").strip()
    record = base64.b64decode(signature, validate=True).decode("utf-8").splitlines()
    if len(record) != 4 or not record[2].startswith("trusted comment: ") or not record[2].endswith(f"\tversion:{version}"):
        raise RuntimeError("the updater signature does not bind this application version")
    return signature


def alternate_signature(artifact, key, *, version=B):
    env = {**clean_signing_env(), "TAURI_SIGNING_PRIVATE_KEY_PATH": str(key), "TAURI_SIGNING_PRIVATE_KEY_PASSWORD": ""}
    tauri("signer", "sign", "--app-version", version, artifact, env=env, quiet=True)
    return signed_version(artifact, version)


def linux_fixtures(directory, offer, key, main):
    wrong_key = dataclasses.replace(offer, signature=alternate_signature(offer.artifact, signer(directory / "wrong-key")))
    raw = directory / "deb-raw"
    command("dpkg-deb", "--raw-extract", offer.artifact, raw)
    control = raw / "DEBIAN/control"
    original = control.read_text(encoding="utf-8")
    wrong_arch = directory / "wrong-arch.deb"
    modified, changes = re.subn(r"^Architecture: amd64$", "Architecture: arm64", original, flags=re.M)
    if changes != 1:
        raise RuntimeError("negative architecture fixture requires the real Linux x64 release deb")
    control.write_text(modified, encoding="utf-8")
    command("dpkg-deb", "--build", "--root-owner-group", raw, wrong_arch)
    arch_offer = dataclasses.replace(offer, artifact=wrong_arch, signature=alternate_signature(wrong_arch, key))
    control.write_text(original, encoding="utf-8")
    restart_deb = directory / "restart-failure.deb"
    postinst = raw / "DEBIAN/postinst"
    if postinst.exists() or not re.fullmatch(r"/usr/bin/[A-Za-z0-9_-]+", str(main)):
        raise RuntimeError("restart-only test cannot safely add a fixture postinst")
    # dpkg really applies signed B. The original process cannot exec the new
    # binary until its mode is restored. Restarting must not fetch B again.
    postinst.write_text(f"#!/bin/sh\nset -eu\nchmod 0644 -- '{main}'\n", encoding="utf-8")
    postinst.chmod(0o755)
    command("dpkg-deb", "--build", "--root-owner-group", raw, restart_deb)
    restart_offer = dataclasses.replace(offer, artifact=restart_deb, signature=alternate_signature(restart_deb, key))
    return wrong_key, arch_offer, restart_offer


def remove_production(info):
    installed = info["installed"]
    kind = info["package"]["format"]
    path = Path(installed["root"])
    binary = Path(installed["main"])
    if hash_file(binary) != info["binary_info"][binary.name]["sha256"]:
        raise RuntimeError("refusing to uninstall anything other than the verified current CI package")
    if kind == "deb":
        subprocess.run(["sudo", "-n", "dpkg", "--remove", "junban"], check=True, timeout=120)
    elif kind == "dmg" and path == Path("/Applications/Junban.app"):
        shutil.rmtree(path)
    elif kind == "nsis" and path == Path(os.environ["LOCALAPPDATA"]) / "Junban":
        subprocess.run([path / "uninstall.exe", "/S"], check=True, timeout=180)
        wait_for("production NSIS uninstall", lambda: not path.exists())
    else:
        raise RuntimeError("unexpected hosted production installation; refusing removal")


def verify_downloads(feed, *hits):
    if feed.hits() != list(hits):
        raise RuntimeError(f"updater request sequence {feed.hits()} != {list(hits)}")


def select_offer(ui, pid, version, feed):
    ui.navigate(pid, "Check for updates")
    ui.observe(pid, f"Junban {version} is available")
    ui.observe(pid, "Junban ephemeral CI update")
    ui.click(pid, "Install update", prefix=True)
    ui.observe(pid, "Install and restart Junban?")
    verify_downloads(feed, "/update")


def start_download(ui, pid, version, feed):
    select_offer(ui, pid, version, feed)
    ui.click(pid, "Install and restart")


def bin_hash(info, binary):
    return info["binary_info"][binary.name]["sha256"]


def same_version(owner, expected, task):
    for path in [owner.binary, owner.host]:
        if hash_file(path) != bin_hash(expected, path):
            raise RuntimeError(f"unexpected installed version or sibling at {path.name}")
    task_preserved(owner, task, TITLE)


def kill_pid(pid):
    if pid in process_table():
        os.kill(pid, signal.SIGTERM)
        wait_for("installed successor cleanup", lambda: pid not in process_table())


def test_preinstall(owner, ui, feed, offer, old, task, matrix, result):
    ui.about(owner.pid)
    for case, state, message, download in matrix:
        feed.set(state)
        if download:
            start_download(ui, owner.pid, state.version, feed)
        else:
            ui.navigate(owner.pid, "Check for updates")
        ui.observe(owner.pid, message, prefix=True)
        verify_downloads(feed, "/update", *(["/artifact"] if download else []))
        same_version(owner, old, task)
        result[case] = {"request_paths": feed.hits(), "data_and_both_binaries_unchanged": True}
    feed.set(offer)
    select_offer(ui, owner.pid, offer.version, feed)
    ui.click(owner.pid, "Cancel")
    verify_downloads(feed, "/update")
    same_version(owner, old, task)
    result["cancel_consent"] = {"request_paths": feed.hits(), "data_and_both_binaries_unchanged": True}


def run_successor(owner, ui, before, previous_pid, expected, task, expected_assets):
    pid = owner.attach(not_pid=previous_pid)
    old = owner.process
    try:
        if owner.instance == before or old.wait(timeout=15) != 0:
            raise RuntimeError("previous owner did not exit after admitting a distinct replacement")
        ui.witness_task_window(pid, TITLE)
        ui.observe(pid, WORKSPACE_MARKER)
        same_version(owner, expected, task)
        if asset_manifest(expected_assets) != expected["assets_sha256"]:
            raise RuntimeError("installed update did not preserve the exact production dist")
        return {"visible_native_workspace": True, "new_pid": pid, "task_preserved": True,
                "real_plugin_handshake": handshake(owner), "process_tree": capture_tree(pid, owner.host, 1)}
    finally:
        kill_pid(pid)


@contextlib.contextmanager
def installed_stage(name, owner, ui, feed, result):
    pid = owner.pid
    try:
        yield
    except RuntimeError:
        diagnostic = {"stage": name, "requests": feed.hits(), "owner_exit": owner.process.poll()}
        result["failed_install_stage"] = diagnostic
        if platform.system() == "Linux" and diagnostic["owner_exit"] is None:
            diagnostic["visible_status"] = [
                text for text in (
                    "Could not close Junban's windows", "Installation failed:",
                    "Could not open installed Junban:", "Not a compatible Junban update:",
                    DOWNLOAD_FAILURE, "Downloading", "Check for updates",
                ) if ui.query(pid, text, prefix=True)
            ]
        elif platform.system() == "Windows":
            from windows_handoff import observe
            diagnostic["windows_handoff"] = observe(owner, result)
        raise


def run_cases(directory, target, bundles, production, result):
    name, kind, _ = TARGETS[target]
    linux = name == "Linux"
    key = signer(directory / "test-key")
    with Feed().running() as feed:
        a_package, _ = build_version(directory / "a", bundles, kind, A, feed, key)
        b_package, offer = build_version(directory / "b", bundles, kind, B, feed, key)
        if not linux:
            key.unlink()
        remove_production(production)
        old = validate(target, a_package, directory / "a.json")
        new = validate(target, b_package, directory / "b.json", inspect_only=True)
        result.update({"version_a": A, "version_b": B, "a_installer_sha256": old["package"]["sha256"],
                       "b_installer_sha256": new["package"]["sha256"], "signed_payload_sha256": hash_file(offer.artifact),
                       "installed_a": old["binary_info"], "expected_b": new["binary_info"]})
        binary = Path(old["installed"]["main"])
        dist = Path(old["installed"]["dist"])
        profile = default_profile(directory / "profile")
        cwd = directory / "outside-checkout"
        ui = NativeUi(directory)
        faults = [("bad_signature", dataclasses.replace(offer, fault="bad_signature"), DOWNLOAD_FAILURE, True)]
        restricted_path = None
        if linux:
            wrong_key, wrong_arch, restart_offer = linux_fixtures(directory, offer, key, binary)
            key.unlink()
            without_elevation = directory / "without-elevation"
            restricted = directory / "native-tools"
            # dpkg-deb --field uses tar and rm through PATH. Keep package
            # validation working in both fixtures; only elevation should vary.
            for tools in (restricted, without_elevation):
                tools.mkdir()
                (tools / "tar").symlink_to("/usr/bin/tar")
                (tools / "rm").symlink_to("/usr/bin/rm")
            (restricted / "sudo").symlink_to("/usr/bin/sudo")
            restricted_path = str(restricted)
            feed_failure = "Could not check the update feed."
            location_failure = "The update feed offered an untrusted download location"
            faults.extend([
                ("no_update", dataclasses.replace(offer, fault="no_update"), "No update is available.", False),
                ("feed_unavailable", dataclasses.replace(offer, fault="feed_unavailable"), feed_failure, False),
                ("feed_redirect", dataclasses.replace(offer, fault="feed_redirect"), feed_failure, False),
                ("different_origin", dataclasses.replace(offer, fault="different_origin"), location_failure, False),
                ("hostname_artifact", dataclasses.replace(offer, fault="hostname_artifact"), location_failure, False),
                ("artifact_redirect", dataclasses.replace(offer, fault="artifact_redirect"), DOWNLOAD_FAILURE, True),
                ("interrupted_download", dataclasses.replace(offer, fault="interrupted"), DOWNLOAD_FAILURE, True),
                ("wrong_key", wrong_key, DOWNLOAD_FAILURE, True),
                ("wrong_architecture", wrong_arch, "Not a compatible Junban update:", True),
                ("wrong_signed_version", dataclasses.replace(offer, version="0.1.92"), DOWNLOAD_FAILURE, True),
            ])
        tests = result["cases"]
        with Owner(binary, profile, cwd, launch_args=("--hidden",), path=restricted_path) as owner:
            # A separate invocation of the same native CLI opens the hidden owner.
            opener = owner.launch()
            task = add_task(owner, TITLE)
            tests["pre_update_handshake"] = activate(owner)
            ui.witness_task_window(owner.pid, TITLE)
            ui.observe(owner.pid, WORKSPACE_MARKER)
            opener.wait(timeout=15)
            test_preinstall(owner, ui, feed, offer, old, task, faults, tests)
        with (Owner(binary, profile, cwd, launch_args=("--hidden",), path=restricted_path) as owner,
              installed_stage("valid_upgrade", owner, ui, feed, result), contextlib.ExitStack() as handoff):
            old_pid, instance = owner.pid, owner.instance
            if ui.query(old_pid, WORKSPACE_MARKER):
                raise RuntimeError("hidden updater fixture already had a visible workspace")
            opened = owner.launch()
            ui.witness_task_window(old_pid, TITLE)
            ui.about(old_pid)
            if opened.wait(timeout=15) != 0:
                raise RuntimeError("native second invocation did not open the existing hidden owner")
            ready = threading.Event() if target == "aarch64-pc-windows-msvc" else None
            feed.set(dataclasses.replace(offer, artifact_ready=ready) if ready is not None else offer)
            start_download(ui, old_pid, B, feed)
            if ready is not None:
                from windows_shell import private_shell
                # Explorer's first-login windows can cover the consent button.
                # NSIS needs its shell only for relaunch, after a real approval.
                wait_for("download request after consent", lambda: "/artifact" in feed.hits(), seconds=10)
                handoff.enter_context(private_shell())
                ready.set()
            tests["valid_upgrade"] = run_successor(owner, ui, instance, old_pid, new, task, dist)
            tests["valid_upgrade"]["hidden_owner_opened_before_consent"] = True
            verify_downloads(feed, "/update", "/artifact")
        if linux:
            # Restore A without touching the synthetic owner's profile, then
            # exercise the failure paths separately from the valid upgrade.
            subprocess.run(["sudo", "-n", "dpkg", "--install", a_package], check=True, timeout=120)
            with (Owner(binary, profile, cwd, path=str(without_elevation)) as owner,
                  installed_stage("elevation_failure_retry", owner, ui, feed, result)):
                ui.about(owner.pid)
                feed.set(offer)
                start_download(ui, owner.pid, B, feed)
                ui.observe(owner.pid, "Installation failed:", prefix=True)
                if (hash_file(binary) != bin_hash(old, binary)
                        or hash_file(owner.host) != bin_hash(old, owner.host)):
                    raise RuntimeError("elevation fixture unexpectedly replaced an installed binary")
                verify_downloads(feed, "/update", "/artifact")
                old_pid, instance = owner.pid, owner.instance
                ui.click(old_pid, RESTART_ACTION)
                tests["elevation_failure_retry"] = run_successor(owner, ui, instance, old_pid, old, task, dist)
                verify_downloads(feed, "/update", "/artifact")
            with (Owner(binary, profile, cwd, path=restricted_path) as owner,
                  installed_stage("restart_only_recovery", owner, ui, feed, result)):
                old_pid, instance = owner.pid, owner.instance
                ui.about(old_pid)
                feed.set(restart_offer)
                start_download(ui, old_pid, B, feed)
                try:
                    ui.observe(old_pid, "Could not open installed Junban:", prefix=True)
                    if hash_file(binary) != bin_hash(new, binary):
                        raise RuntimeError("restart-only fixture did not apply version B")
                finally:
                    subprocess.run(["sudo", "-n", "chmod", "0755", "--", binary], check=True, timeout=15)
                ui.click(old_pid, RESTART_ACTION)
                tests["restart_only_recovery"] = run_successor(owner, ui, instance, old_pid, new, task, dist)
                verify_downloads(feed, "/update", "/artifact")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, choices=TARGETS)
    parser.add_argument("--bundle-dir", required=True, type=Path)
    parser.add_argument("--production-evidence", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        parser.error("signed update scenarios replace versioned installs and require a disposable GitHub-hosted VM")
    production = json.loads(args.production_evidence.read_bytes())
    result = {"commit": production["commit"], "target": args.target, "cases": {}, "status": "failed"}
    try:
        with tempfile.TemporaryDirectory(prefix="junban-ci-update-", dir=os.environ["RUNNER_TEMP"]) as temp:
            run_cases(Path(temp), args.target, args.bundle_dir.resolve(), production, result)
        result["status"] = "passed"
    except HostedUiUnavailable as error:
        result["status"] = "not_observed_hosted_runner_limit"
        result["limitation"] = str(error)
        raise
    finally:
        evidence(args.output, result)
        print(json.dumps({k: v for k, v in result.items() if k not in ("installed_a", "expected_b")}, indent=2))


if __name__ == "__main__":
    main()

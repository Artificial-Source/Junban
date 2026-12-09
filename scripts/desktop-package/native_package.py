"""Build the native desktop app and package it with cargo-packager, without Tauri's bundler."""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import platform
import shutil
import subprocess
import tempfile
import tomllib
from pathlib import Path

from install import ROOT, TARGETS, ensure_bytes, expanded, install, installed_acl, one, signature
from scan import ScanError, binary_info, command, hash_file
from smoke import wait_for

CRATE = ROOT / "crates/junban-native"
PRODUCT = "Junban Native"
BINARY = "junban-native"
FORMATS = {"deb": "deb", "dmg": "app,dmg", "nsis": "nsis"}
INSTALLER = {"deb": "*.deb", "dmg": "*.dmg", "nsis": "*-setup.exe"}
# Inputs that would change what is built, signed or notarised.
PRIVATE = ("JUNBAN_NATIVE_", "JUNBAN_UPDATE_", "CARGO_PACKAGER_SIGN_", "TAURI_SIGNING_", "APPLE_")


def window_observer(scratch):
    """`visible(pid, title)` from the pilot's launch smoke, which needs no accessibility permission."""
    spec = importlib.util.spec_from_file_location("native_pilot_smoke", ROOT / "scripts/desktop-qa/native-pilot-smoke.py")
    smoke = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(smoke)
    return smoke.observer(scratch)


def package(target, out, *, version=None, endpoint=None, public_key=None):
    """Build for this machine and return its installer in the new directory `out`.

    An update feed is compiled in only when `endpoint` and `public_key` are given.
    """
    kind = TARGETS[target][1]
    env = {name: value for name, value in os.environ.items() if not name.startswith(PRIVATE)}
    if version:
        env["JUNBAN_NATIVE_VERSION"] = version
    if endpoint:
        env.update(JUNBAN_UPDATE_ENDPOINT=endpoint, JUNBAN_UPDATE_PUBLIC_KEY=public_key)
    subprocess.run(["cargo", "build", "--locked", "--release", "-p", BINARY], cwd=ROOT, env=env, check=True)
    config = json.loads((CRATE / "packaging.json").read_bytes())
    # cargo-packager resolves relative paths against its config file, which is temporary here.
    config["icons"] = [str((CRATE / icon).resolve(strict=True)) for icon in config["icons"]]
    for resource in config["resources"]:
        resource["src"] = str((CRATE / resource["src"]).resolve(strict=True))
    manifest = tomllib.loads((ROOT / "Cargo.toml").read_text(encoding="utf-8"))
    out.mkdir(parents=True)
    config.update(version=version or manifest["workspace"]["package"]["version"],
                  binariesDir=str(ROOT / "target/release"), outDir=str(out))
    with tempfile.TemporaryDirectory(prefix="junban-native-packaging-") as scratch:
        overlay = Path(scratch) / "packaging.json"
        overlay.write_text(json.dumps(config), encoding="utf-8")
        subprocess.run(["cargo-packager", "--config", overlay, "--formats", FORMATS[kind]],
                       cwd=ROOT, env=env, check=True)
    return one(out.glob(INSTALLER[kind]), f"{kind} installer")


def update_payload(target, installer):
    """The file an installed copy downloads: the installer itself, or the macOS bundle as an archive."""
    if TARGETS[target][1] != "dmg":
        return installer
    bundle = one(installer.parent.glob("*.app"), "application bundle")
    payload = bundle.with_name(bundle.name + ".tar.gz")
    # Keep AppleDouble companions out of the archive; they are not part of the signed bundle.
    subprocess.run(["tar", "-czf", payload, "-C", bundle.parent, bundle.name],
                   env={**os.environ, "COPYFILE_DISABLE": "1"}, check=True)
    return payload


def installed_main(kind):
    if kind == "deb":
        return Path("/usr/bin") / BINARY
    if kind == "dmg":
        return Path("/Applications") / f"{PRODUCT}.app/Contents/MacOS" / BINARY
    return Path(os.environ["LOCALAPPDATA"]) / PRODUCT / f"{BINARY}.exe"


def install_package(target, installer):
    """Scan the expanded package, install it, and prove the installed binary is the packaged one."""
    system, kind, binary_format = TARGETS[target]
    if platform.system() != system:
        raise ScanError(f"{target} packages install on {system} only")
    main = installed_main(kind)
    with tempfile.TemporaryDirectory(prefix="junban-native-package-") as scratch:
        with expanded(installer, kind, Path(scratch)) as (source, scan):
            packaged = one((path for path in source.rglob(main.name) if path.is_file()), "packaged executable")
            info = binary_info(packaged)
            if not info or info["format"] != binary_format or info["machines"] != [target.split("-", 1)[0]]:
                raise ScanError(f"wrong target architecture for {packaged}: {info}")
            root = install(installer, source, kind, PRODUCT)
            ensure_bytes(packaged, main)
            return {
                "commit": command("git", "rev-parse", "HEAD", cwd=ROOT), "target": target,
                "runner": {"os": platform.platform(), "architecture": platform.machine(),
                           "image": os.environ.get("ImageOS"), "version": os.environ.get("ImageVersion")},
                "package": {"name": installer.name, "sha256": hash_file(installer), "format": kind,
                            "bytes": installer.stat().st_size, "os_signature": signature(installer)},
                "expanded": scan, "binary_info": {main.name: {**info, "sha256": hash_file(main)}},
                "installed": {"main": str(main), "root": str(root), "bytes": main.stat().st_size,
                              "owner_modes_acl": installed_acl((main,)), "main_os_signature": signature(main)},
            }


def uninstall(kind):
    main = installed_main(kind)
    if kind == "deb":
        subprocess.run(["sudo", "-n", "dpkg", "--remove", BINARY], check=True, timeout=120)
    elif kind == "dmg":
        shutil.rmtree(main.parents[2])
    else:
        subprocess.run([main.with_name("uninstall.exe"), "/S"], check=True, timeout=180)
        # The uninstaller hands over to a copy of itself and returns before it finishes.
        wait_for("NSIS uninstall", lambda: not main.parent.exists(), seconds=180)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=TARGETS, required=True)
    parser.add_argument("--out", type=Path, required=True, help="new directory for the packaged files")
    parser.add_argument("--install-evidence", type=Path,
                        help="also install on this disposable hosted runner and write the receipt here")
    opts = parser.parse_args()
    if opts.install_evidence and os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        parser.error("installing changes this machine's packages and requires a disposable GitHub-hosted VM")
    installer = package(opts.target, opts.out.resolve())
    print(f"Packaged {installer.name} ({hash_file(installer)}, {installer.stat().st_size} bytes)")
    if opts.install_evidence:
        receipt = install_package(opts.target, installer)
        opts.install_evidence.parent.mkdir(parents=True, exist_ok=True)
        opts.install_evidence.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
        print(json.dumps({key: receipt[key] for key in ("runner", "package", "binary_info", "installed")}, indent=2))


if __name__ == "__main__":
    main()

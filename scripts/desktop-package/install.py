"""Install the selected native artifact, then attest its exact deployed files."""
from __future__ import annotations

import argparse
import contextlib
import json
import os
import platform
import plistlib
import stat
import subprocess
import tempfile
from pathlib import Path

from scan import ScanError, Scanner, asset_manifest, binary_info, command, external_archive, hash_file
from third_party_sources import verify_distribution
from voice_guard import frontend, verify_embedded

ROOT = Path(__file__).resolve().parents[2]
TARGETS = {
    "x86_64-unknown-linux-gnu": ("Linux", "deb", "ELF"),
    "x86_64-apple-darwin": ("Darwin", "dmg", "Mach-O"),
    "aarch64-apple-darwin": ("Darwin", "dmg", "Mach-O"),
    "x86_64-pc-windows-msvc": ("Windows", "nsis", "PE"),
    "aarch64-pc-windows-msvc": ("Windows", "nsis", "PE"),
}


def one(paths, label):
    values = list(paths)
    if len(values) != 1:
        raise ScanError(f"expected one {label}; found {values}")
    return values[0]


def artifact_in(bundles, kind):
    pattern = {"deb": "deb/*.deb", "dmg": "dmg/*.dmg", "nsis": "nsis/*-setup.exe"}[kind]
    return one(bundles.glob(pattern), f"{kind} installer")


def windows_powershell(env=None):
    # Windows PowerShell grandchildren of pwsh must not inherit its module
    # directories; they precede the matching built-in Windows modules.
    env = {name: value for name, value in (os.environ if env is None else env).items()
           if name.upper() != "PSMODULEPATH"}
    root = next((value for name, value in env.items() if name.upper() == "SYSTEMROOT"), None)
    if not root:
        raise ScanError("Windows PowerShell requires SystemRoot")
    executable = Path(root) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    return (executable, "-NoLogo", "-NoProfile", "-NonInteractive"), env


def powershell(script, env=None):
    args, env = windows_powershell(env)
    return command(*args, "-Command", "$ErrorActionPreference='Stop'; " + script, env=env)


def webview():
    if platform.system() == "Linux":
        return command("dpkg-query", "-W", "-f=${Version}", "libwebkit2gtk-4.1-0")
    if platform.system() == "Darwin":
        plist = Path("/System/Library/Frameworks/WebKit.framework/Versions/Current/Resources/Info.plist")
        with plist.open("rb") as source:
            return plistlib.load(source)["CFBundleVersion"]
    # The app uses the OS-installed Evergreen runtime, not a bundled browser.
    version = powershell(
        "$id='{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'; "
        "$roots=@('HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients',"
        "'HKLM:\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients','HKCU:\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients'); "
        "$roots | ForEach-Object { Get-ItemPropertyValue -LiteralPath (Join-Path $_ $id) -Name pv "
        "-ErrorAction SilentlyContinue } | Sort-Object -Unique"
    )
    if not version or version == "0.0.0.0":
        raise ScanError("installed WebView2 runtime not found")
    return version.splitlines()


def installed_acl(paths):
    inventory = sorted({p for path in paths for p in (path, *path.parents)})
    result = {}
    for path in inventory:
        info = path.lstat()
        if path.is_symlink() or getattr(info, "st_file_attributes", 0) & 0x400:
            raise ScanError(f"installed path is redirected: {path}")
        if os.name == "nt":
            env = {**os.environ, "JUNBAN_ACL_PATH": str(path)}
            result[str(path)] = json.loads(powershell(
                "$a=Get-Acl -LiteralPath $env:JUNBAN_ACL_PATH; "
                "@{owner=$a.Owner; sddl=$a.Sddl} | ConvertTo-Json -Compress", env
            ))
        else:
            acl = (command("getfacl", "--absolute-names", "--numeric", "--", path)
                   if platform.system() == "Linux" else command("ls", "-ledn", path))
            result[str(path)] = {"uid": info.st_uid, "gid": info.st_gid,
                                 "mode": oct(stat.S_IMODE(info.st_mode)), "acl": acl}
    return result


def signature(path):
    if platform.system() == "Darwin":
        result = subprocess.run(["codesign", "-dv", "--verbose=4", path], capture_output=True, text=True)
        return result.stderr.strip()
    if os.name == "nt":
        return powershell("(Get-AuthenticodeSignature -LiteralPath $env:JUNBAN_SIGN_PATH).Status.ToString()",
                          {**os.environ, "JUNBAN_SIGN_PATH": str(path)})
    return "Debian package; no OS publisher signing performed by this workflow"


def bundle_layout(root, kind):
    if kind == "dmg":
        contents = root / "Contents"
        with (contents / "Info.plist").open("rb") as source:
            main = contents / "MacOS" / plistlib.load(source)["CFBundleExecutable"]
        return main, main.with_name("junban-plugin-host"), contents / "Resources" / "dist"
    suffix = ".exe" if kind == "nsis" else ""
    if kind == "nsis":
        host = one(root.rglob("junban-plugin-host.exe"), "NSIS bundled sibling host")
        folder = host.parent
    else:
        folder = root / "usr/bin"
        host = folder / "junban-plugin-host"
    main = one((p for name in ("junban-desktop", "junban")
                if (p := folder / (name + suffix)).is_file()), "main Junban executable")
    dist = one((p.parent for p in root.rglob("index.html") if p.parent.name == "dist"), "production dist tree")
    return main, host, dist


def ensure_bytes(source, destination):
    if destination.is_symlink() or not destination.is_file() or hash_file(source) != hash_file(destination):
        raise ScanError(f"installed bytes did not match expanded artifact: {destination}")


@contextlib.contextmanager
def expanded(artifact, kind, work):
    if kind == "dmg":
        mount = work / "mount"
        mount.mkdir()
        command("hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, artifact)
        try:
            summary = Scanner().tree(mount, dmg_link=True)
            yield one(mount.glob("*.app"), "DMG application"), summary
        finally:
            command("hdiutil", "detach", mount)
    else:
        root = work / "expanded"
        if kind == "deb":
            command("dpkg-deb", "--raw-extract", artifact, root)
        else:
            external_archive(artifact, root, "NSIS")
        yield root, Scanner().tree(root)


def install(artifact, source, kind, product="Junban"):
    if kind == "deb":
        subprocess.run(["sudo", "-n", "dpkg", "--install", artifact], check=True, timeout=120)
        return Path("/")
    if kind == "dmg":
        destination = Path("/Applications") / source.name
        if destination.exists():
            raise ScanError(f"refusing to overwrite a prior install: {destination}")
        command("ditto", "--rsrc", "--extattr", "--acl", source, destination)
        return destination
    destination = Path(os.environ["LOCALAPPDATA"]) / product
    if destination.exists():
        raise ScanError(f"refusing to overwrite a prior install: {destination}")
    # /S only removes prompts; no /D or alternate install mode.
    subprocess.run([artifact, "/S"], check=True, timeout=180)
    installed = powershell(
        f"$p='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{product}'; "
        "(Get-ItemPropertyValue -LiteralPath $p -Name InstallLocation).Trim('\"')"
    )
    if Path(installed) != destination:
        raise ScanError("NSIS did not register the default per-user install directory")
    return destination


def validate(target, artifact, evidence, *, inspect_only=False, fresh_dist=None, revision=None, embed_depfile=None):
    platform_name, kind, binary_format = TARGETS[target]
    machine = target.split("-", 1)[0]
    if platform.system() != platform_name:
        raise ScanError(f"{target} verification requires a {platform_name} host")
    tauri_dir = ROOT / "src-tauri"
    for path in (tauri_dir / "tauri.conf.json", *tauri_dir.glob("tauri.*.conf.json")):
        config = json.loads(path.read_bytes())
        if "updater" in config.get("plugins", {}) or config.get("bundle", {}).get("createUpdaterArtifacts"):
            raise ScanError(f"normal desktop configuration must not define an updater: {path.name}")
    with tempfile.TemporaryDirectory(prefix="junban-package-") as scratch:
        with expanded(artifact, kind, Path(scratch)) as (source, scan):
            main, host, dist = bundle_layout(source, kind)
            notice = tauri_dir / "MPL-SOURCES.txt"
            ensure_bytes(notice, dist.parent / notice.name)
            fresh = asset_manifest(fresh_dist or ROOT / "dist")
            verify_distribution(fresh)
            if asset_manifest(dist) != fresh:
                raise ScanError("packaged web assets do not match the fresh production dist")
            expected = {}
            for executable in (main, host):
                info = binary_info(executable)
                if not info or info["format"] != binary_format or info["machines"] != [machine]:
                    raise ScanError(f"wrong target architecture for {executable}: {info}")
                expected[executable.name] = {**info, "sha256": hash_file(executable)}
            result = {
                "commit": revision or command("git", "rev-parse", "HEAD", cwd=ROOT), "target": target,
                "runner": {"os": platform.platform(), "architecture": platform.machine(),
                           "image": os.environ.get("ImageOS"), "version": os.environ.get("ImageVersion")},
                "package": {"name": artifact.name, "sha256": hash_file(artifact), "format": kind,
                            "os_signature": signature(artifact)},
                "expanded": scan, "binary_info": expected, "assets_sha256": fresh,
            }
            if embed_depfile is not None:
                result["tauri_embed"] = verify_embedded(main, embed_depfile, frontend(tauri_dir))
            if not inspect_only:
                destination = install(artifact, source, kind)
                relative_to = main.parent if kind == "nsis" else source
                installed_main = destination / main.relative_to(relative_to)
                installed_host = destination / host.relative_to(relative_to)
                installed_dist = destination / dist.relative_to(relative_to)
                ensure_bytes(notice, installed_dist.parent / notice.name)
                if kind == "deb":
                    files = [p for p in source.rglob("*") if p.is_file()
                             and "DEBIAN" not in p.relative_to(source).parts]
                    for p in files:
                        ensure_bytes(p, destination / p.relative_to(source))
                    installed_scan = Scanner().tree(installed_dist, "installed-dist")
                    for path in (installed_main, installed_host):
                        with path.open("rb") as stream:
                            # Shared /usr/bin is not an application-owned tree.
                            scanner = Scanner()
                            scanner.inspect(stream, path.name, 0, path)
                            installed_scan["native_files"].update(scanner.native)
                else:
                    installed_scan = Scanner().tree(destination, "installed")
                    for before, after in ((main, installed_main), (host, installed_host)):
                        ensure_bytes(before, after)
                if asset_manifest(installed_dist) != fresh:
                    raise ScanError("installed asset manifest/hash mismatch")
                result["installed"] = {
                    "main": str(installed_main), "host": str(installed_host), "dist": str(installed_dist),
                    "root": str(destination), "scan": installed_scan, "webview": webview(),
                    "owner_modes_acl": installed_acl((installed_main, installed_host)),
                    "main_os_signature": signature(installed_main),
                    "host_os_signature": signature(installed_host),
                }
            evidence.parent.mkdir(parents=True, exist_ok=True)
            evidence.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
            return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=TARGETS, required=True)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--bundle-dir", type=Path)
    inputs.add_argument("--artifact", type=Path)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--inspect-only", action="store_true", help="do not claim installed evidence")
    parser.add_argument("--embed-depfile", type=Path, help="prove the packaged main embeds this build's checked frontend")
    parser.add_argument("--fresh-dist", type=Path, help="production dist from an explicitly reused build")
    parser.add_argument("--artifact-revision", help="revision of an explicitly reused build")
    opts = parser.parse_args()
    artifact = opts.artifact or artifact_in(opts.bundle_dir, TARGETS[opts.target][1])
    if (opts.fresh_dist is None) != (opts.artifact_revision is None):
        parser.error("explicitly reused builds require both --fresh-dist and --artifact-revision")
    result = validate(opts.target, artifact.resolve(strict=True), opts.evidence,
                      inspect_only=opts.inspect_only, fresh_dist=opts.fresh_dist, revision=opts.artifact_revision,
                      embed_depfile=opts.embed_depfile)
    print(f"Verified {result['package']['name']} ({result['package']['sha256']})")
    if installed := result.get("installed"):
        keys = ("main", "host", "webview", "owner_modes_acl", "main_os_signature", "host_os_signature")
        print(json.dumps({"runner": result["runner"], "binaries": result["binary_info"],
                          "installed": {key: installed[key] for key in keys}}, indent=2))


if __name__ == "__main__":
    main()

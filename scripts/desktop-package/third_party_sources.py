"""Verify packaged voice assets or collect the identified source inputs (not a complete source offer)."""
import argparse
import json
import shutil
import tempfile
import urllib.request
from fnmatch import fnmatchcase
from pathlib import Path

from scan import ScanError, asset_manifest, hash_file
from third_party_notices import OUTPUT, lock_stamp

LICENSES = Path(__file__).resolve().parents[2] / "public/licenses"


def verify_distribution(files, licenses=LICENSES):
    """Use the same relative paths and digests as the native install receipt."""
    manifest = json.loads((licenses / "sources.json").read_bytes())
    if OUTPUT not in manifest["notices"]:
        raise ScanError(f"source manifest omits required attribution: {OUTPUT}")
    for name in ("sources.json", *manifest["notices"]):
        if files.get(f"licenses/{name}") != hash_file(licenses / name):
            raise ScanError(f"missing or changed third-party notice: licenses/{name}")
    with (licenses / OUTPUT).open(encoding="utf-8") as notices:
        notices.readline()
        if notices.readline().rstrip("\n") != lock_stamp(licenses.parents[1]):
            raise ScanError(f"dependency locks changed; regenerate {OUTPUT} with third_party_notices.py")
    for pattern, expected in manifest["assetDigests"].items():
        actual = sorted(digest for path, digest in files.items() if fnmatchcase(path, pattern))
        if actual != sorted(expected):
            raise ScanError(f"shipped assets no longer match the third-party source manifest: {pattern}")


def collect_inputs(destination, archives):
    """Keep upstream archives intact. Do not extract or execute anything downloaded."""
    destination.mkdir(parents=True, exist_ok=True)
    for name, record in archives.items():
        target = destination / name
        if target.exists():
            if hash_file(target) != record["sha256"]:
                raise ScanError(f"existing source archive has wrong digest: {target}")
            continue
        with tempfile.TemporaryDirectory(dir=destination) as temp:
            download = Path(temp) / "download"
            with urllib.request.urlopen(record["url"], timeout=60) as response, download.open("wb") as out:
                shutil.copyfileobj(response, out)
            if hash_file(download) != record["sha256"]:
                raise ScanError(f"source archive digest mismatch: {name}")
            download.replace(target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    cmd = parser.add_subparsers(dest="action", required=True)
    cmd.add_parser("verify", help="check a built renderer tree offline").add_argument("dist", type=Path)
    cmd.add_parser("collect", help="fetch the identified Piper/Kokoro inputs and candidates only").add_argument(
        "directory", type=Path)
    args = parser.parse_args()
    if args.action == "verify":
        verify_distribution(asset_manifest(args.dist))
    else:
        collect_inputs(args.directory, json.loads((LICENSES / "sources.json").read_bytes())["archives"])
        print("Inputs collected; see NOTICE.txt for the unverified source and build steps.")

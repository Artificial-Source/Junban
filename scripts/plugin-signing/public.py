"""Refresh public inputs in an isolated candidate; never accepts private material."""

import filecmp
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile

REGISTRY = Path("plugins/registry")
REFERENCES = Path("plugins/reference")
INCLUDE = Path("crates/junban-server/src/bundled_registry_include.rs")
PINS = tuple(map(Path, (
    "crates/junban-server/src/tests_api.rs",
    "scripts/run-phase7-plugin-dogfood.py",
    "scripts/check-phase7-wave5-performance.py",
    "scripts/desktop-package/smoke.py",
    "public/licenses/sources.json",
)))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def rust_outputs():
    for name in ("automation", "pomodoro"):
        root = REFERENCES / f"{name}-rust"
        yield root, root / "artifacts" / f"{name}.wasm", root / "reference-authority.json"


def retain():
    for root, wasm, authority in rust_outputs():
        fresh = root / f"target/wasm32-wasip2/release/junban_reference_{wasm.stem}.wasm"
        shutil.copyfile(fresh, wasm)
        text = authority.read_text()
        # Keep the reviewed import/export, WIT and reproducibility authorities intact.
        for field, value in (("size_bytes", str(wasm.stat().st_size)), ("sha256", json.dumps(digest(wasm.read_bytes())))):
            text, count = re.subn(rf'("{field}": )[^,\n]+', rf'\g<1>{value}', text)
            if count != 1:
                raise ValueError(f"expected exactly one {field} in {authority}")
        authority.write_text(text)


def pins(index_path):
    # The Rust CLI already verified this index and the package directory. Read the
    # signed payload, not the envelope hash returned by sha256sum on index.jri.
    data = index_path.read_bytes()[12:-64]
    entries = json.loads(data)["entries"]
    return {**{e["plugin_id"]: e["package_sha256"] for e in entries},
            "publisher": entries[0]["publisher_key_id"], "index": digest(data)}


def refresh(old_registry, new_registry):
    before = pins(old_registry / "index.jri")
    after = pins(new_registry / "index.jri")
    if before.keys() != after.keys():
        raise ValueError("changing the set of references requires a reviewed pin migration")
    replacements = {old: after[key] for key, old in before.items()}
    for path in PINS:
        text = path.read_text()
        text = re.sub(r"[a-f0-9]{64}", lambda m: replacements.get(m[0], m[0]), text)
        path.write_text(text)
    for name in ("sha256", "index.jri", "root-public-key.bin", "publisher-public-key.bin"):
        old = old_registry / name
        if name == "sha256":
            shutil.rmtree(old)  # Isolated copy of the already verified package directory.
        (new_registry / name).replace(old)
    (new_registry / "include.rs").replace(INCLUDE)


def publish(destination, *, compare=False):
    packages = REGISTRY / "sha256"
    new = set(packages.glob("*.jbp"))
    old = {p.relative_to(destination) for p in (destination / packages).glob("*.jbp")}
    files = [*PINS, INCLUDE, REGISTRY / "index.jri", REGISTRY / "root-public-key.bin",
             REGISTRY / "publisher-public-key.bin", *new]
    for _, wasm, authority in rust_outputs():
        files.extend((wasm, authority))
    if compare:
        if old != new:
            raise ValueError("published package set differs from verified stage")
        for path in files:
            target = destination / path
            if target.is_symlink() or not target.is_file() or not filecmp.cmp(path, target, shallow=False):
                raise ValueError(f"published file differs from verified stage: {path}")
        print("Published public artifacts and live pins match the verified stage")
        return
    for path in files:
        target = destination / path
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as temporary:
            temp = Path(temporary.name)
        try:
            shutil.copyfile(path, temp)
            temp.chmod(path.stat().st_mode & 0o777)
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)
    for retired in old - new:
        (destination / retired).unlink()


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["retain"]:
            retain()
        case ["refresh", new_registry]:
            refresh(REGISTRY, Path(new_registry))
        case ["publish", destination]:
            publish(Path(destination))
        case ["compare", destination]:
            publish(Path(destination), compare=True)
        case _:
            sys.exit("expected retain, refresh DIRECTORY, publish DIRECTORY or compare DIRECTORY")

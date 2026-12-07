"""Generate public/licenses/THIRD-PARTY.txt from frozen Cargo and pnpm inputs.

Run `pnpm install --frozen-lockfile`, then `python3 scripts/desktop-package/third_party_notices.py`.
Only this maintainer command fetches missing upstream texts; package inspection stays offline.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import urllib.request
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GUESTS = ("plugins/reference/automation-rust", "plugins/reference/pomodoro-rust")
LOCKS = ("Cargo.lock", "pnpm-lock.yaml", *(f"{guest}/Cargo.lock" for guest in GUESTS))
BINS = ("junban-server", "junban-cli", "junban-mcp", "junban-desktop", "junban-plugin-host")
OUTPUT = "THIRD-PARTY.txt"
SLINT_LICENSE = "LicenseRef-Slint-Royalty-free-2.0"
DOC = re.compile(r"^(?:licen[cs]es?|copying|notices?|copyrights?|authors|patents|unlicense|"
                 r"third[-_ ]?party[-_ ]?(?:notices?|licenses?)(?:text)?)(?:[._ -]|$)", re.I)


def lock_stamp(root):
    digest = hashlib.sha256()
    for name in LOCKS:
        digest.update(name.encode() + b"\0" + hashlib.sha256((root / name).read_bytes()).digest())
    return "Dependency locks SHA-256: " + digest.hexdigest()


def command(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True, encoding="utf-8")


def named_texts(directory, explicit=()):
    """Include bundled subcomponent notices, not source code or other installed packages."""
    paths = set(explicit)
    for parent, dirs, files in os.walk(directory):
        dirs[:] = [d for d in dirs if d not in {"node_modules", ".git"}]
        relative = Path(parent).relative_to(directory)
        for name in files:
            path = relative / name
            # Some crates include the whole SPDX license dataset as source/test data.
            if path.parts[:3] == ("src", "text", "licenses"):
                continue
            if (DOC.match(name) or name.lower().endswith(".license.txt") or
                    path.parts[0].lower() in {"licenses", "licences"}):
                if path.suffix.lower() not in {".rs", ".js", ".mjs", ".map", ".ts", ".json"}:
                    paths.add(path.as_posix())
    return {name: (directory / name).read_text(encoding="utf-8-sig") for name in sorted(paths)}


# Published workspace members sometimes omit their repository-level license files.
# Resolve ONLY reviewed names at the exact revision in the crate's .cargo_vcs_info.json.
REPO_TEXTS = {
    "AccessKit/accesskit": "AUTHORS LICENSE-APACHE LICENSE-MIT LICENSE.chromium",
    "aclysma/profiling": "LICENSE-APACHE LICENSE-MIT",
    "brendanzab/gl-rs": "LICENSE",
    "DioxusLabs/taffy": "LICENSE",
    "gfx-rs/rspirv": "LICENSE",
    "mondeja/rspolib": "LICENSE",
    "nical/lyon": "LICENSE-APACHE LICENSE-MIT",
    "rust-skia/rust-skia": "LICENSE",
    "dropbox/rust-alloc-no-stdlib": "LICENSE",
    "DoumanAsh/clipboard-win": "LICENSE",
    "madsmtm/objc2": "LICENSE.md",
    "bytecodealliance/wasmtime": "LICENSE",
    "OpenByteDev/dlopen2": "LICENSE",
    "jni-rs/jni-rs": "LICENSE-MIT LICENSE-APACHE",
    "jni-rs/jni-sys": "LICENSE-MIT LICENSE-APACHE",
    "tauri-apps/libappindicator-rs": "LICENSE-MIT LICENSE-APACHE",
    "h4llow3En/mac-notification-sys": "LICENSE-MIT LICENSE-Apache",
    "rust-mobile/ndk": "LICENSE-MIT LICENSE-APACHE",
    "rust-windowing/android-ndk-rs": "LICENSE-MIT LICENSE-APACHE",
    "rustls/rustls-platform-verifier": "LICENSE-MIT LICENSE-APACHE",
    "tauri-apps/tauri": "LICENSE-MIT LICENSE-APACHE-2.0 LICENSE.spdx",
    "uuid-rs/uuid": "COPYRIGHT LICENSE-MIT LICENSE-APACHE",
    "bytecodealliance/wasm-tools": "LICENSE-MIT LICENSE-APACHE LICENSE-Apache-2.0_WITH_LLVM-exception",
    "wravery/webview2-rs": "LICENSE",
    "retep998/winapi-rs": "LICENSE-MIT LICENSE-APACHE",
}


@cache
def upstream(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        return response.read().decode("utf-8-sig")


def permission(license_id):
    # Use the permission/warranty only. Never assign another project's copyright
    # to a package whose publisher provided an SPDX declaration but no license file.
    source = {"MIT": "ONNX-Runtime-MIT.txt", "ISC": "VAD-and-Silero.txt"}[license_id]
    text = (ROOT / "public/licenses" / source).read_text(encoding="utf-8").split("\n---")[0]
    return text[text.index("Permission "):]


def cargo_texts(pkg):
    name = pkg["name"]
    directory = Path(pkg["manifest_path"]).parent
    declared = [pkg["license_file"]] if pkg["license_file"] else []
    texts = named_texts(directory, declared)
    if SLINT_LICENSE in (pkg["license"] or "").split(" OR "):
        # Preserve third-party credits while omitting the unselected alternative Slint terms.
        selected = f"LICENSES/{SLINT_LICENSE}.md"
        if selected not in texts:
            raise ValueError(f"Missing selected Slint license: {name}@{pkg['version']}")
        for alternative in ("LICENSES/GPL-3.0-only.txt", "LICENSES/LicenseRef-Slint-Software-3.0.md"):
            texts.pop(alternative, None)
    if name == "jiff-tzdb":
        # The crate's own license does not describe its embedded IANA TZif data.
        with (directory / "tzname.rs").open(encoding="utf-8") as names:
            version = re.search(r'\bVERSION:.*?"([0-9]{4}[a-z]+)"', names.readline())
        if not version:
            raise ValueError(f"Cannot identify the IANA data release in {name}@{pkg['version']}")
        url = f"https://data.iana.org/time-zones/tzdb-{version[1]}/LICENSE"
        texts[f"concatenated-zoneinfo.dat (IANA TZif data, {version[1]}): {url}"] = upstream(url)
    # A dependency's vendored library license is not a license for the dependency itself.
    if any("/" not in n or n in declared or n.lower().startswith("licenses/") for n in texts):
        return texts
    if name == "selectors" and pkg["license"] == "MPL-2.0":
        texts["lib.rs (source notice)"] = (directory / "lib.rs").read_text(encoding="utf-8").split("*/", 1)[0] + "*/"
        texts["MPL-2.0.txt"] = (ROOT / "public/licenses/MPL-2.0.txt").read_text(encoding="utf-8")
        return texts
    if (name, pkg["version"]) in {("dispatch", "0.2.0"), ("drm-fourcc", "2.2.0"), ("libseat", "0.2.4"), ("libseat-sys", "0.2.0")}:
        # These archives and their exact upstream revisions declare MIT but contain no license file.
        assert pkg["license"] == "MIT"
        texts["MIT permission text (declared in Cargo.toml)"] = permission("MIT")
        return texts
    repo_url = pkg["repository"]
    if not repo_url:
        if name in {"cranelift-assembler-x64", "cranelift-assembler-x64-meta"}:
            repo_url = "https://github.com/bytecodealliance/wasmtime"
        elif name == "libappindicator-sys":
            repo_url = "https://github.com/tauri-apps/libappindicator-rs"
    repo = "/".join((repo_url or "").removeprefix("https://github.com/").split("/")[:2])
    if repo not in REPO_TEXTS:
        raise ValueError(f"Review missing upstream license: {name}@{pkg['version']}")
    if name in {"winapi-i686-pc-windows-gnu", "winapi-x86_64-pc-windows-gnu"} and pkg["version"] == "0.4.0":
        # Both architecture manifests in this winapi 0.3.9 tree identify 0.4.0;
        # the older registry archives predate .cargo_vcs_info.json.
        revision = "796a8e6c2971dc2ff1bcff166e6671284f9b5b6b"
        texts["src/lib.rs (source notice)"] = (directory / "src/lib.rs").read_text(encoding="utf-8").split("#!", 1)[0]
    else:
        revision = json.loads((directory / ".cargo_vcs_info.json").read_bytes())["git"]["sha1"]
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError(f"Missing source revision for {name}")
    files = REPO_TEXTS[repo]
    if repo == "madsmtm/objc2" and revision in {
        # The older Apple bindings ship the full MIT grant as LICENSE.txt, not the later SPDX summary.
        "4fc083f1c6d6784577e38b0ee8dbd344481e2fd2",
        "5237cbf081d04ef75a1f6a207b4018e7c1ae7438",
        "e282618be4c3a3b9542957e0c8540e9588472ce8",
    }:
        files = "LICENSE.txt"
    for file in files.split():
        url = f"https://raw.githubusercontent.com/{repo}/{revision}/{file}"
        texts[url] = upstream(url)
    if repo == "madsmtm/objc2" and files == "LICENSE.md":
        texts["MIT permission text (referenced by upstream LICENSE.md)"] = permission("MIT")
    return texts


def tree_packages(tree):
    return {(m[1], m[2]) for line in tree.splitlines()
            if (m := re.match(r"^(?:\d+\|)?(\S+) v(\S+)", line))}


def rust_packages():
    from install import TARGETS
    from provenance import cargo_tree

    crates = {}
    for path in (".", *GUESTS):
        manifest = str(ROOT / path / "Cargo.toml")
        data = json.loads(command("cargo", "metadata", "--locked", "--all-features", "--format-version=1",
                                  "--manifest-path", manifest))
        if path == ".":
            # Each executable has its own features. Do not unify the five roots.
            normal = set().union(*(tree_packages(cargo_tree(ROOT, target, name))
                                   for target in TARGETS for name in BINS))
        else:
            normal = tree_packages(command("cargo", "tree", "--frozen", "--manifest-path", manifest,
                                          "--target", "wasm32-wasip2", "--edges", "normal,no-proc-macro",
                                          "--prefix", "none", "--format", "{p}"))
        for pkg in data["packages"]:
            key = (pkg["name"], pkg["version"])
            if not pkg["source"] or (path != "." and key not in normal):
                continue
            if pkg["source"] != "registry+https://github.com/rust-lang/crates.io-index":
                raise ValueError(f"Review new Cargo source for {key}: {pkg['source']}")
            mode = ("native" if path == "." else "bundled Rust guest") if key in normal else "other locked"
            prior = crates.get(key)
            if prior and prior[0] != pkg["id"]:
                raise ValueError(f"Ambiguous crate identity: {key}")
            modes = prior[1] if prior else set()
            modes.add(mode)
            crates[key] = (pkg["id"], modes, pkg)
    for (name, version), (_, modes, pkg) in sorted(crates.items()):
        yield (f"cargo {name}@{version}", ", ".join(sorted(modes)), pkg["license"], ", ".join(pkg["authors"]),
               f"https://crates.io/api/v1/crates/{name}/{version}/download", cargo_texts(pkg))


def browser_graph(graph):
    packages = {}

    def walk(deps):
        for name, item in deps.items():
            # Transformers' browser export does not use these Node-only branches.
            if name in {"sharp", "onnxruntime-node"}:
                continue
            directory = Path(item["path"])
            key = (name, item["version"].split("(", 1)[0])
            packages[key] = directory
            walk(item.get("dependencies", {}))
            walk(item.get("optionalDependencies", {}))

    walk(graph["dependencies"])
    return packages


def js_packages():
    graph, = json.loads(command(shutil.which("pnpm"), "list", "--prod", "--depth", "Infinity", "--json"))
    for (name, version), directory in sorted(browser_graph(graph).items()):
        pkg = json.loads((directory / "package.json").read_bytes())
        if (pkg["name"], pkg["version"]) != (name, version):
            raise ValueError(f"Installed package does not match pnpm graph: {name}@{version}")
        texts = named_texts(directory)
        if name in {"onnxruntime-web", "onnxruntime-common"}:
            texts["ONNX-Runtime-MIT.txt"] = (ROOT / "public/licenses/ONNX-Runtime-MIT.txt").read_text(encoding="utf-8")
        if (name, version) == ("@ricky0123/vad-web", "0.0.31"):
            texts["VAD-and-Silero.txt"] = (ROOT / "public/licenses/VAD-and-Silero.txt").read_text(encoding="utf-8")
        if not texts:
            known = {("guid-typescript", "1.0.9"): "ISC"}
            if known.get((name, version)) != pkg["license"]:
                raise ValueError(f"Review missing npm license file: {name}@{version}")
            texts["Declared permission text; tarball has no license file"] = permission(pkg["license"])
        author = pkg.get("author", "")
        if isinstance(author, dict):
            author = author.get("name", "")
        yield (f"npm {name}@{version}", "browser production graph", pkg["license"], author,
               f"https://registry.npmjs.org/{name}/-/{name.split('/')[-1]}-{version}.tgz", texts)


def render(records, stamp):
    body = ["Junban third-party attribution", stamp, "", "Generate: python3 scripts/desktop-package/third_party_notices.py",
            "Native: normal, non-proc-macro dependencies of server, CLI, MCP, plugin host and desktop",
            "(custom-protocol) on the supported Linux x64, Windows x64/ARM64 and macOS x64/ARM64 targets.",
            "The separate, unshipped native desktop pilot uses Slint under LicenseRef-Slint-Royalty-free-2.0.",
            "Its dependencies are recorded as other locked, not as components of the shipped desktop.",
            "Also included: the rest of the workspace lock (not necessarily shipped), normal dependencies",
            "of the two embedded Rust reference guests, and the pnpm browser production graph, including",
            "transitive/prebundled inputs. Graph membership is not proof every byte was linked. Node-only",
            "sharp and onnxruntime-node subtrees, external system libraries and toolchains are not browser packages.",
            "License expressions and author metadata below are from the packages, not a relicensing or a",
            "claim that every listed author is a copyright holder. Identical texts are printed once in the appendix.",
            "See NOTICE.txt and sources.json for embedded voice code, models, the TypeScript guest and their source locations.", ""]
    texts = {}
    for package, mode, license_id, author, url, docs in records:
        body.extend([f"{package} [{mode}]", f"  Declared license: {license_id}", f"  Package: {url}"])
        if author:
            body.append(f"  Authors: {author}")
        for source, text in sorted(docs.items()):
            text = text.replace("\r\n", "\n").strip()
            if not text or "\0" in text:
                raise ValueError(f"Not a license text: {package}: {source}")
            key = hashlib.sha256(text.encode()).hexdigest()[:16]
            if key in texts and texts[key] != text:
                raise ValueError(f"License identifier collision: {key}")
            texts[key] = text
            body.append(f"  [{key}] {source}")
        body.append("")
    body.append("=== LICENSE AND NOTICE TEXTS ===")
    for key, text in sorted(texts.items()):
        body.extend(["", f"[{key}]", text])
    return "\n".join(body) + "\n"


if __name__ == "__main__":
    from itertools import chain

    content = render(chain(rust_packages(), js_packages()), lock_stamp(ROOT))
    (ROOT / "public/licenses" / OUTPUT).write_bytes(content.encode())

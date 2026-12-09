"""Fail-closed inspection of desktop package trees, dependencies and assets."""
from __future__ import annotations

import base64
import bz2
import gzip
import hashlib
import io
import json
import lzma
import os
import re
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

import prohibited_voice as voice


class ScanError(ValueError):
    pass


NODE = re.compile(r"^(?:node(?:js)?(?:\.exe|\.dll|:.*)?|libnode(?:[.:-].*)?)$", re.I)
BLOCKED = re.compile(
    r"^(?:node_modules|(?:junban[-_])?(?:legacy[-_](?:server|sidecar)|node[-_](?:backend|server)|"
    r"junban[-_](?:server|backend|sidecar))(?:[.\-_].*)?|"
    r"sql[-_](?:js|wasm)(?:[.\-_].*)?|sqlite(?:3)?[-_]wasm(?:[.\-_].*)?)$|\.asar(?:\.unpacked)?$",
    re.I,
)
SQL_WASM = re.compile(rb"(?:sqlite3_(?:open(?:_v2)?|prepare_v[23]|step)\x00|wasm_sqlite3_|sql-wasm)")
SCRIPT = re.compile(
    rb"\binitSqlJs\b|\bSQLITE_WASM_BUNDLER\b|\bsql-wasm(?:\.wasm|\.js)\b|"
    rb"(?:require\s*\(\s*|\bfrom\s+|import\s*\(\s*)['\"](?:node:sqlite|sql\.js(?:/[^'\"]*)?|(?:node:)?(?:express|fastify|koa))['\"]"
)
WASM = b"\x00asm"
ZIP = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")
SEVEN_ZIP = (b"7z\xbc\xaf\x27\x1c", b"\x28\xb5\x2f\xfd", b"MSCF", b"Rar!", b"!<arch>\n")
MACH = (b"\xcf\xfa\xed\xfe", b"\xce\xfa\xed\xfe", b"\xfe\xed\xfa\xcf", b"\xfe\xed\xfa\xce",
        b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf", b"\xbe\xba\xfe\xca", b"\xbf\xba\xfe\xca")
BLOCK = 1024 * 1024


def hash_file(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def command(*arguments, **kwargs):
    return subprocess.run(arguments, check=True, capture_output=True, text=True, **kwargs).stdout.strip()


def name_policy(name, label):
    if NODE.search(name) or BLOCKED.search(name):
        raise ScanError(f"{label}: prohibited package path ({name})")


def member_path(name, label):
    value = PurePosixPath(name.replace("\\", "/"))
    if value.is_absolute() or ".." in value.parts or any(":" in part for part in value.parts):
        raise ScanError(f"{label}: unsafe archive member {name!r}")
    for part in value.parts:
        name_policy(part, f"{label}!{name}")
    return value


def check_imports(label, dependencies):
    for dependency in dependencies:
        name = dependency.replace("\\", "/").rsplit("/", 1)[-1]
        if NODE.search(name) or BLOCKED.search(name):
            raise ScanError(f"{label}: prohibited native dependency {dependency}")


def pe_info(stream):
    """Native PE machine plus regular and delay-loaded DLLs (no host execution)."""
    def read(offset, size):
        stream.seek(offset)
        value = stream.read(size)
        if len(value) != size:
            raise ScanError("short PE header")
        return value

    def int_at(offset):
        return struct.unpack("<I", read(offset, 4))[0]

    pe = int_at(0x3C)
    if read(pe, 4) != b"PE\0\0":
        raise ScanError("invalid PE signature")
    machine, count, _, _, _, optional_size, _ = struct.unpack("<HHIIIHH", read(pe + 4, 20))
    opt = pe + 24
    magic = struct.unpack("<H", read(opt, 2))[0]
    if magic == 0x20B:
        directory = 112
        image_base = struct.unpack("<Q", read(opt + 24, 8))[0]
    elif magic == 0x10B:
        directory = 96
        image_base = int_at(opt + 28)
    else:
        raise ScanError("invalid PE optional header")
    if directory > optional_size or count > 96:
        raise ScanError("invalid PE section count or optional header length")
    sections = [struct.unpack_from("<IIII", read(opt + optional_size + 40 * i, 40), 8) for i in range(count)]

    def offset(rva):
        if 0 < rva < int_at(opt + 60):  # SizeOfHeaders
            return rva
        for _, start, size, raw in sections:
            if start <= rva < start + size:
                return raw + rva - start
        raise ScanError("PE import points outside file sections")

    imports = []
    for index, width, name_field in ((1, 20, 12), (13, 32, 4)):
        if index >= int_at(opt + directory - 4):
            continue
        if directory + 8 * (index + 1) > optional_size:
            raise ScanError("PE import directory outside header")
        rva, size = struct.unpack("<II", read(opt + directory + 8 * index, 8))
        if not rva:
            continue
        for entry in range(min(size // width + 1, 4096)):
            record = read(offset(rva + width * entry), width)
            if not any(record):
                break
            name_rva = struct.unpack_from("<I", record, name_field)[0]
            if index == 13 and not (record[0] & 1):
                name_rva -= image_base
            stream.seek(offset(name_rva))
            name, stop, _ = stream.read(256).partition(b"\0")
            if not stop or not name:
                raise ScanError("malformed PE import name")
            imports.append(name.decode("ascii"))
        else:
            raise ScanError("unterminated PE import directory")
    return {0x8664: "x86_64", 0xAA64: "aarch64", 0x14C: "x86"}.get(machine, hex(machine)), imports


def binary_info(path):
    with path.open("rb") as stream:
        header = stream.read(20)
        if header.startswith(b"MZ"):
            machine, deps = pe_info(stream)
            return {"format": "PE", "machines": [machine], "imports": deps}
        if header.startswith(b"\x7fELF"):
            if len(header) != 20 or header[5] not in (1, 2):
                raise ScanError(f"{path}: invalid ELF header")
            code = int.from_bytes(header[18:20], "little" if header[5] == 1 else "big")
            deps = re.findall(r"\(NEEDED\).*?\[(.+?)\]", command("readelf", "-dW", path))
            return {"format": "ELF", "machines": [{62: "x86_64", 183: "aarch64"}.get(code, str(code))], "imports": deps}
        if header[:4] in MACH:
            machines = command("lipo", "-archs", path).replace("arm64", "aarch64").split()
            deps = re.findall(r"^\s+(.+?) \(compatibility version", command("otool", "-L", path), re.M)
            return {"format": "Mach-O", "machines": machines, "imports": deps}
    return None


def brotli_decode(data):
    # Node is part of the build toolchain; Python has no stdlib Brotli.
    return subprocess.run(["node", "-e",
                           'process.stdout.write(require("node:zlib").brotliDecompressSync('
                           'require("node:fs").readFileSync(0), {maxOutputLength: 128 * 1024 ** 2}))'],
                          input=data, stdout=subprocess.PIPE, check=True).stdout


def asar(header):
    # Electron ASAR starts with two Chromium pickles followed by an archive tree.
    if len(header) < 26 or not header.startswith(b"\x04\x00\x00\x00"):
        return False
    _, size, inner_size, length = struct.unpack_from("<IIII", header)
    return length <= inner_size <= size and size - inner_size == 4 and header[16:26] == b'{"files":{'


def external_archive(path, destination, kind="nested"):
    seven = shutil.which("7z") or shutil.which("7zz")
    if not seven and os.name == "nt":
        seven = str(Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "7-Zip/7z.exe")
    if not seven:
        raise ScanError(f"{path.name}: 7-Zip is required for {kind} inspection")
    # Only extract after validating every member reported by the native unpacker.
    # Links are not needed in NSIS or our nested production data.
    options = ["-tNsis"] if kind == "NSIS" else []
    entries = command(seven, "l", "-slt", *options, "--", path, encoding="utf-8", errors="strict")
    if "----------" not in entries:
        raise ScanError(f"{path.name}: missing {kind} listing")
    entries = entries.split("----------", 1)[1]
    count = 0
    for line in entries.splitlines():
        if line.startswith("Path = "):
            member_path(line.removeprefix("Path = "), path.name)
            count += 1
        elif line.startswith(("Symbolic Link = ", "Hard Link = ", "Alternate Stream = +")):
            raise ScanError(f"{path.name}: unsupported link or alternate stream")
    if not count:
        raise ScanError(f"{path.name}: empty {kind} listing")
    command(seven, "x", "-y", f"-o{destination}", *options, "--", path)


DATA_URL = re.compile(rb"data:[\w.+/;:=-]{0,240};base64,", re.I)
BASE64_END = re.compile(rb"[^A-Za-z0-9+/=]")


class Scanner:
    def __init__(self):
        self.files = 0
        self.archives = 0
        self.native = {}
        self.decoded = 0
        self.voice_findings = {}

    def tree(self, directory, prefix="", *, dmg_link=False):
        if not directory.is_dir() or directory.is_symlink():
            raise ScanError(f"missing package tree: {directory}")
        for item in sorted(directory.rglob("*")):
            relative = item.relative_to(directory).as_posix()
            label = f"{prefix}!{relative}" if prefix else relative
            name_policy(item.name, label)
            if item.is_symlink() or getattr(item.lstat(), "st_file_attributes", 0) & 0x400:
                if not (dmg_link and relative == "Applications" and os.readlink(item) == "/Applications"):
                    raise ScanError(f"{label}: unexpected link or reparse point")
            elif item.is_file():
                with item.open("rb") as stream:
                    self._inspect(stream, label, 0, item)
            elif not item.is_dir():
                raise ScanError(f"{label}: unsupported filesystem entry")
        self.require_clean_voice()
        return {"files": self.files, "nested_archives": self.archives, "native_files": self.native}

    def write_nested(self, destination, block, label):
        self.decoded += len(block)
        if self.decoded > 2 * 1024**3:
            raise ScanError(f"{label}: nested package exceeds inspection limit")
        destination.write(block)

    def nested(self, stream, label, depth):
        with tempfile.SpooledTemporaryFile(max_size=8 * BLOCK) as seekable:
            while block := stream.read(BLOCK):
                self.write_nested(seekable, block, label)
            seekable.seek(0)
            self._inspect(seekable, label, depth)

    def inline(self, stream, offset, label, depth):
        # BLOCK is a multiple of four. Read straight from the encoded payload,
        # even when its header or base64 data straddles the outer scan window.
        stream.seek(offset)
        child = f"{label}!data-url@{offset}"
        with tempfile.SpooledTemporaryFile(max_size=8 * BLOCK) as decoded:
            while encoded := stream.read(BLOCK):
                stop = BASE64_END.search(encoded)
                if stop:
                    encoded = encoded[:stop.start()]
                if encoded:
                    self.write_nested(decoded, base64.b64decode(encoded + b"=" * (-len(encoded) % 4),
                                                                 validate=True), child)
                offset += len(encoded)
                if stop:
                    break
            if decoded.tell():
                decoded.seek(0)
                self._inspect(decoded, child, depth + 1)
        return offset

    def inspect(self, stream, label, depth, path=None):
        self._inspect(stream, label, depth, path)
        self.require_clean_voice()

    def require_clean_voice(self):
        if self.voice_findings:
            raise ScanError("prohibited voice components:\n" + "\n".join(
                f"  {name}: {reason}" for name, reason in sorted(self.voice_findings.items())))

    def _inspect(self, stream, label, depth, path=None):
        if depth > 10:
            raise ScanError(f"{label}: excessive archive nesting")
        self.files += 1
        if reason := voice.path_reason(label):
            self.voice_findings[label] = reason
        header = stream.read(512)
        stream.seek(0)
        filename = label.rsplit("!", 1)[-1].rsplit("/", 1)[-1].lower()
        try:
            if header.startswith(ZIP) or filename.endswith((".zip", ".jar")):
                self.archives += 1
                with zipfile.ZipFile(stream) as archive:
                    for member in archive.infolist():
                        member_path(member.filename, label)
                        if stat.S_ISLNK(member.external_attr >> 16):
                            raise ScanError(f"{label}!{member.filename}: unexpected ZIP link")
                        if not member.is_dir():
                            with archive.open(member) as source:
                                self.nested(source, f"{label}!{member.filename}", depth + 1)
                return
            if header[257:262] == b"ustar" or filename.endswith((".tar", ".tgz", ".tar.gz", ".txz", ".tar.xz", ".tar.bz2")):
                self.archives += 1
                with tarfile.open(fileobj=stream, mode="r:*") as archive:
                    for member in archive:
                        member_path(member.name, label)
                        if member.isdir():
                            continue
                        if not member.isfile():
                            raise ScanError(f"{label}!{member.name}: unexpected TAR special entry")
                        with archive.extractfile(member) as source:
                            self.nested(source, f"{label}!{member.name}", depth + 1)
                return
            for magic, extension, decoder in ((b"\x1f\x8b", ".gz", gzip.GzipFile), (b"BZh", ".bz2", bz2.BZ2File),
                                               (b"\xfd7zXZ\0", ".xz", lzma.LZMAFile)):
                if header.startswith(magic) or filename.endswith(extension):
                    self.archives += 1
                    with (decoder(fileobj=stream, mode="rb") if decoder is gzip.GzipFile else decoder(stream, mode="rb")) as source:
                        child = filename.removesuffix(extension) if filename.endswith(extension) else "decoded"
                        self.nested(source, f"{label}!{child}", depth + 1)
                    return
            if filename.endswith(".br"):
                self.archives += 1
                if stream.seek(0, os.SEEK_END) > 128 * BLOCK:
                    raise ScanError(f"{label}: Brotli asset exceeds inspection limit")
                stream.seek(0)
                self.nested(io.BytesIO(brotli_decode(stream.read())), f"{label}!{filename[:-3]}", depth + 1)
                return
            if header.startswith(SEVEN_ZIP) or filename.endswith((".7z", ".rar", ".zst", ".deb", ".cab", ".msi")):
                self.archives += 1
                with tempfile.TemporaryDirectory() as temp:
                    root = Path(temp)
                    if path is None:
                        path = root / filename
                        with path.open("wb") as target:
                            shutil.copyfileobj(stream, target)
                    destination = root / "unpacked"
                    external_archive(path, destination)
                    for item in sorted(destination.rglob("*")):
                        relative = item.relative_to(destination).as_posix()
                        child = f"{label}!{relative}"
                        member_path(relative, label)
                        if item.is_symlink() or not (item.is_dir() or item.is_file()):
                            raise ScanError(f"{child}: unexpected extracted entry")
                        if item.is_file():
                            with item.open("rb") as source:
                                self.nested(source, child, depth + 1)
                return
            if asar(header):
                raise ScanError(f"{label}: prohibited Electron ASAR archive")
            our_binary = header.startswith((b"MZ", b"\x7fELF")) or header[:4] in MACH
            if our_binary:
                if path is None:
                    with tempfile.TemporaryDirectory() as temp:
                        native = Path(temp) / "inspect"
                        with native.open("wb") as target:
                            shutil.copyfileobj(stream, target)
                        info = binary_info(native)
                    stream.seek(0)
                else:
                    info = binary_info(path)
                check_imports(label, info["imports"])
                self.native[label] = info
            self.content(stream, header, label, filename, our_binary, depth)
        except (OSError, ValueError, UnicodeError, RuntimeError, tarfile.TarError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
            if isinstance(error, ScanError):
                raise
            raise ScanError(f"{label}: cannot inspect package entry: {error}") from error

    def content(self, stream, header, label, filename, native, depth):
        script = filename.endswith((".js", ".cjs", ".mjs", ".html", ".map", ".json")) or header.startswith(b"#!")
        wasm = header.startswith(WASM)
        is_deb_control = label.endswith("DEBIAN/control")
        prose = not (native or wasm or b"\0" in header) and (
            filename.endswith((".md", ".txt", ".rst")) or
            (filename.endswith(".json") and re.search(r"(?:^|[!/])(?:licenses|docs)/", label, re.I)))
        if filename == "package.json":
            stream.seek(0)
            if reason := voice.manifest_reason(stream):
                self.voice_findings[label] = reason
        size = stream.seek(0, os.SEEK_END)
        digest = voice.candidate_digest(size)
        if reason := voice.header_reason(stream, header, size):
            self.voice_findings[label] = reason
        stream.seek(0)
        overlap = b""
        next_url = 0
        while block := stream.read(BLOCK):
            data = overlap + block
            if b"64," in data:
                end = stream.tell()
                start = end - len(data)
                while match := DATA_URL.search(data, max(0, next_url - start)):
                    next_url = self.inline(stream, start + match.end(), label, depth)
                    stream.seek(end)
            if digest is not None:
                digest.update(block)
            if label not in self.voice_findings and (reason := voice.content_reason(data, prose)):
                self.voice_findings[label] = reason
            if (wasm and SQL_WASM.search(data)) or (script and SCRIPT.search(data)):
                raise ScanError(f"{label}: prohibited SQL WASM or Node backend in production assets")
            if native and any(marker in data for marker in (b"node_module_register\0", b"napi_register_module_v1\0", b"_ZN4node5StartE")):
                raise ScanError(f"{label}: prohibited Node runtime marker")
            if is_deb_control:
                for dependencies in re.findall(rb"^(?:Pre-Depends|Depends|Recommends|Suggests):\s*(.+)$", data, re.M):
                    check_imports(label, re.split(r"[,|\s(]+", dependencies.decode("utf-8")))
            overlap = data[-512:]
        if digest is not None and digest.hexdigest() == voice.HASHES[size]:
            self.voice_findings[label] = f"known SHA-256 {digest.hexdigest()}"


def asset_manifest(dist):
    files = {}
    for path in sorted(dist.rglob("*")):
        if path.is_symlink() or getattr(path.lstat(), "st_file_attributes", 0) & 0x400:
            raise ScanError(f"unexpected production asset link: {path}")
        if path.is_file():
            files[path.relative_to(dist).as_posix()] = hash_file(path)
    graph = json.loads((dist / ".vite/manifest.json").read_bytes())
    if "index.html" not in graph:
        raise ScanError("production manifest is missing index.html entry")
    for entry in graph.values():
        for file in [entry["file"], *entry.get("css", ()), *entry.get("assets", ())]:
            if file not in files:
                raise ScanError(f"production manifest references missing asset: {file}")
    if "index.html" not in files:
        raise ScanError("production manifest tree lacks index.html")
    return files


if __name__ == "__main__":
    try:
        print(json.dumps(Scanner().tree(Path(sys.argv[1])), indent=2))
    except ScanError as error:
        sys.exit(str(error))

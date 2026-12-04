import gzip
import io
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path

from scan import ScanError, Scanner, asset_manifest, check_imports


def zip_bytes(name, data):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(name, data)
    return output.getvalue()


class ScanTests(unittest.TestCase):
    def fixture(self, name, data):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            Scanner().tree(root)

    def test_rejects_runtime_and_legacy_paths(self):
        for name in ("NODE.EXE", "libnode.so.108", "x/node_modules/foo/index.js", "app.asar",
                     "junban-server.exe", "junban_backend-x64", "assets/sql-wasm-8450.wasm"):
            with self.subTest(name=name), self.assertRaisesRegex(ScanError, "prohibited"):
                self.fixture(name, b"not a program")

    def test_rejects_renamed_asar_and_sql(self):
        asar_json = b'{"files":{"index.js":{"offset":"0","size":2}}}'
        asar = (4).to_bytes(4, 'little') + (len(asar_json) + 8).to_bytes(4, 'little')
        asar += (len(asar_json) + 4).to_bytes(4, 'little') + len(asar_json).to_bytes(4, 'little')
        for data in (asar + asar_json + b"  ", b"\0asm\1\0\0\0sqlite3_open\0sqlite3_prepare_v2",
                     b"/* prettier */function initSqlJs() {}", b'const x = require("node:sqlite");'):
            with self.subTest(data=data), self.assertRaisesRegex(ScanError, "prohibited"):
                self.fixture("assets/chunk.ed753.js", data)

    def test_rejects_runtime_inside_disguised_nested_archives(self):
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode="w") as archive:
            nested = zip_bytes("bin/Node.Exe", b"bogus")
            member = tarfile.TarInfo("res/data.bin")
            member.size = len(nested)
            archive.addfile(member, io.BytesIO(nested))
        with self.assertRaisesRegex(ScanError, "data.bin.*Node.Exe"):
            self.fixture("data/no-extension", gzip.compress(output.getvalue()))

    def test_scans_gzip_assets_inside_a_tar_update(self):
        def package(script):
            output = io.BytesIO()
            with tarfile.open(fileobj=output, mode="w:gz") as archive:
                data = gzip.compress(script)
                member = tarfile.TarInfo("Junban.app/Contents/Resources/dist/assets/main-ab12.js.gz")
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
            return output.getvalue()

        with self.subTest("clean JavaScript"):
            self.fixture("Junban.app.tar.gz", package(b"console.log('hello')"))
        with self.subTest("prohibited decoded JavaScript"), self.assertRaisesRegex(
            ScanError, r"main-ab12\.js\.gz!main-ab12\.js: prohibited"
        ):
            self.fixture("Junban.app.tar.gz", package(b'const x = require("node:sqlite");'))

    def test_rejects_encrypted_or_malformed_archive_instead_of_skipping(self):
        with self.assertRaisesRegex(ScanError, "cannot inspect"):
            self.fixture("data.zip", b"PK\x03\x04truncated")

    def test_rejects_entries_escaping_the_archive(self):
        with self.assertRaisesRegex(ScanError, "unsafe archive member"):
            self.fixture("data.bin", zip_bytes("../voice.bin", b"sound"))

    def test_allows_voice_wasm_and_sibling_host(self):
        self.fixture("assets/speech-a84f.wasm", b"\0asm\x01\0\0\0OrtRun\0emscripten")
        self.fixture("assets/voice.js", b'const voice = "onnxruntime-web";')
        self.fixture("bin/junban-plugin-host", b"regular allowed path")
        self.fixture("data.zip", zip_bytes("assets/speech.wasm", b"\0asm\x01\0\0\0piper"))

    def test_rejects_native_node_dependency_regardless_of_executable_name(self):
        for dependency in ("libnode.so.115", "NODE.DLL", "@rpath/libnode.23.dylib", "nodejs:any"):
            with self.subTest(dependency=dependency), self.assertRaisesRegex(ScanError, "dependency"):
                check_imports("innocent", [dependency])
        check_imports("junban-plugin-host", ["libsqlite3.so.0", "libgtk-3.so.0", "kernel32.dll"])

    @unittest.skipUnless(sys.platform == "linux" and shutil.which("cc"), "native ELF fixture requires cc")
    def test_rejects_real_renamed_elf_linking_node(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            lib = root / "libnode-fixture.so"
            (root / "library.c").write_text("int fixture(void) { return 0; }\n")
            (root / "entry.c").write_text("extern int fixture(void); int main(void) { return fixture(); }\n")
            package = root / "package"
            package.mkdir()
            subprocess.run(["cc", "-shared", "-fPIC", "-Wl,-soname,libnode-fixture.so", "-o", lib,
                            root / "library.c"], check=True)
            subprocess.run(["cc", "-o", package / "renamed-program", root / "entry.c", lib], check=True)
            with self.assertRaisesRegex(ScanError, "renamed-program: prohibited native dependency libnode-fixture.so"):
                Scanner().tree(package)

    def test_assets_must_match_fresh_production_tree_including_unlisted_files(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / ".vite").mkdir()
            (root / ".vite/manifest.json").write_text('{"index.html":{"file":"index.html"}}')
            (root / "index.html").write_bytes(b"alpha")
            actual = asset_manifest(root)
            (root / "additional.wasm").write_bytes(b"new file")
            self.assertNotEqual(asset_manifest(root), actual)
            (root / "index.html").unlink()
            with self.assertRaisesRegex(ScanError, "manifest.*index.html"):
                asset_manifest(root)


if __name__ == "__main__":
    unittest.main()

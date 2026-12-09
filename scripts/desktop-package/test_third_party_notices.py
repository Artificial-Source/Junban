import json
import tempfile
import unittest
from pathlib import Path

from scan import ScanError, hash_file
from third_party_notices import LOCKS, OUTPUT, browser_graph, lock_stamp, named_texts, render
from third_party_sources import verify_distribution


class AttributionTests(unittest.TestCase):
    def test_preserves_version_specific_and_nested_notices_without_repeating_identical_text(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            records = []
            for version in ("1.0.0", "2.0.0"):
                package = root / version
                (package / "vendor").mkdir(parents=True)
                (package / "LICENSE-MIT").write_text(f"Copyright {version} authors")
                (package / "vendor/NOTICE.txt").write_text("Shared upstream attribution")
                (package / "vendor/LICENSE.rs").write_text("Source code, not a notice")
                records.append((f"cargo example@{version}", "native", "MIT", "", "", named_texts(package)))
            output = render(records, "test stamp")
            for version in ("1.0.0", "2.0.0"):
                self.assertIn(f"cargo example@{version}", output)
                self.assertIn(f"Copyright {version} authors", output)
            self.assertEqual(output.count("vendor/NOTICE.txt"), 2)
            self.assertEqual(output.count("Shared upstream attribution"), 1)
            self.assertNotIn("Source code, not a notice", output)

    def test_browser_dependencies_survive_when_also_used_by_node_only_branch(self):
        def node(name, version="1", **children):
            return {"version": version, "path": f"store/{name}/{version}", "dependencies": children}
        graph = {"dependencies": {
            "sharp": node("sharp", native=node("native"), shared=node("shared")),
            "renderer": node("renderer", shared=node("shared"), other=node("other", "2")),
            "other": node("other", "1"),
        }}
        self.assertEqual(set(browser_graph(graph)), {("renderer", "1"), ("shared", "1"), ("other", "1"), ("other", "2")})

    def test_stale_lock_fails_even_when_the_packaged_notice_is_byte_identical(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            licenses = root / "public/licenses"
            licenses.mkdir(parents=True)
            for name in LOCKS:
                lock = root / name
                lock.parent.mkdir(parents=True, exist_ok=True)
                lock.write_text("first version")
            (licenses / OUTPUT).write_text(render([], lock_stamp(root)))
            (licenses / "sources.json").write_text(json.dumps({"notices": [OUTPUT], "assetDigests": {}}))
            files = {f"licenses/{path.name}": hash_file(path) for path in licenses.iterdir()}
            verify_distribution(files, licenses)
            (root / "pnpm-lock.yaml").write_text("updated dependency")
            with self.assertRaisesRegex(ScanError, "regenerate THIRD-PARTY.txt"):
                verify_distribution(files, licenses)

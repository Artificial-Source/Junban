import json
import shutil
import tempfile
import unittest
from pathlib import Path

from scan import ScanError, asset_manifest, hash_file
from third_party_notices import LOCKS, OUTPUT, lock_stamp
from third_party_sources import collect_inputs, verify_distribution


class ThirdPartySourcesTests(unittest.TestCase):
    def test_missing_notice_or_substituted_engine_in_fresh_and_packaged_trees(self):
        # Two identically incomplete dist trees pass an ordinary package-vs-build comparison.
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            licenses = root / "public/licenses"
            licenses.mkdir(parents=True)
            (licenses / "NOTICE.txt").write_text("Voice engine notices")
            for name in LOCKS:
                lock = root / name
                lock.parent.mkdir(parents=True, exist_ok=True)
                lock.write_text("frozen")
            (licenses / OUTPUT).write_text("Attributions\n" + lock_stamp(root) + "\n")
            dist = root / "dist"
            (dist / "assets").mkdir(parents=True)
            (dist / ".vite").mkdir()
            (dist / "index.html").write_text("Junban")
            (dist / ".vite/manifest.json").write_text('{"index.html":{"file":"index.html"}}')
            engine = dist / "assets/voice-hash.wasm"
            engine.write_bytes(b"engine version one")
            (licenses / "sources.json").write_text(json.dumps({
                "notices": ["NOTICE.txt", OUTPUT], "assetDigests": {"assets/*.wasm": [hash_file(engine)]},
            }))
            shutil.copytree(licenses, dist / "licenses")
            verify_distribution(asset_manifest(dist), licenses)
            engine.write_bytes(b"engine version two")
            with self.assertRaisesRegex(ScanError, "source manifest"):
                verify_distribution(asset_manifest(dist), licenses)
            (dist / "licenses/NOTICE.txt").unlink()
            with self.assertRaisesRegex(ScanError, "NOTICE.txt"):
                verify_distribution(asset_manifest(dist), licenses)

    def test_retrieval_never_publishes_unverified_bytes(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "upstream.tar.gz"
            source.write_bytes(b"source revision one")
            records = {"candidate.tar.gz": {"url": source.as_uri(), "sha256": hash_file(source)}}
            out = root / "collected"
            target = out / "candidate.tar.gz"
            source.write_bytes(b"different source")
            with self.assertRaisesRegex(ScanError, "digest mismatch"):
                collect_inputs(out, records)
            self.assertFalse(target.exists())
            source.write_bytes(b"source revision one")
            collect_inputs(out, records)
            self.assertEqual(target.read_bytes(), source.read_bytes())
            target.write_bytes(b"modified local copy")
            with self.assertRaisesRegex(ScanError, "existing source archive"):
                collect_inputs(out, records)
            self.assertEqual(target.read_bytes(), b"modified local copy")

"""CPU, profile and paired-observation checks; no graphical session needed."""
import json
from pathlib import Path
import tempfile
import unittest

from desktop import persona, sequence, summarize
from desktop_env import digest, verified_deb
from desktop_idle import delta, stat


class DesktopSamples(unittest.TestCase):
    def test_pid_reuse_and_thread_retirement_do_not_make_negative_idle(self):
        self.assertEqual(delta({(17, 40): 1272, (23, 31): 911}, {(17, 42): 0, (23, 31): 912}), 1)

    def test_proc_names_with_parentheses_preserve_cpu_and_birth_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            (path / 'stat').write_text('211 (WebKit) ( worker) S 210 210 210 0 -1 0 0 0 0 0 13 27 71 83 0 0 1 0 9123 0 0')
            self.assertEqual(stat(path), (9123, 40))

    def test_package_cannot_be_relabelled_or_replaced_after_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'package.deb'
            path.write_bytes(b'build A')
            receipt = Path(tmp) / 'candidate-inputs.json'
            receipt.write_text(json.dumps(dict(source='a'*40, sha256={'installer': digest(path)})))
            with self.assertRaisesRegex(ValueError, 'mismatch'):
                verified_deb('b'*40, path, receipt)
            path.write_bytes(b'build B')
            with self.assertRaisesRegex(ValueError, 'mismatch'):
                verified_deb('a'*40, path, receipt)

    def test_persona_refuses_wal_left_beside_frozen_database(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); profile = root / 'profile'; profile.mkdir()
            db = profile / 'junban.sqlite3'; db.write_bytes(b'closed test fixture')
            info = dict(persona='small', as_of='2026-12-03', seed=22, pending=2, completed=0, projects=0, tags=0,
                        files={db.name: digest(db)})
            (root / 'manifest.json').write_text(json.dumps(info))
            self.assertEqual(persona(root)['pending'], 2)
            (profile / 'junban.sqlite3-wal').touch()
            with self.assertRaises(ValueError):
                persona(root)

    def test_matched_median_is_not_the_difference_of_medians(self):
        a, b = (1, 9, 100), (3, 104, 99)
        order = list(sequence(['A', 'B'], 3))
        self.assertEqual(order, [(1,'A'), (1,'B'), (2,'B'), (2,'A'), (3,'A'), (3,'B')])
        rows = [dict(arm=k, pair=i, launch_ms=(a if k == 'A' else b)[i-1], settled=dict(bytes=100),
                     tray_show_ms=12, capture_open_ms=5, idle=dict(cpu_ms=100, voluntary_switches=23,
                     proc_wakeups=None, perf_wakeups=None, pss_drift_bytes=-12)) for i,k in order]
        text = summarize(dict(classification='not-evidence', samples=rows, artifacts={'A': {}, 'B': {}}))
        self.assertIn('2.00 [-1.00, 95.00]', next(s for s in text.splitlines() if 'launch_ms' in s))
        self.assertIn('unavailable', next(s for s in text.splitlines() if 'perf_wakeups' in s))


if __name__ == '__main__':
    unittest.main()

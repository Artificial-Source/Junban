import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/desktop-qa'))
from matrix import matrix, TARGETS


class EvidenceTest(unittest.TestCase):
    def test_never_borrows_ui_or_benchmark_observations_across_artifacts(self):
        a = {'mode': 'lifecycle', 'artifact': {'deb_sha256': 'a' * 64, 'revision': '1' * 40},
             'verdict': 'failed', 'observations': {'hidden_login_launch': {'classification': 'stand-in'}}}
        b = {'mode': 'measure', 'artifact': {'deb_sha256': 'b' * 64, 'revision': '2' * 40},
             'verdict': 'over-budget', 'summary': {'at_or_below_target': False}}
        target = TARGETS[0]
        m = matrix([(target, 'a.json', a), (target, 'b.json', b)])['targets']
        self.assertEqual(len(m), 5)
        self.assertIn('hidden_login_launch', m[target][0]['stand_in'])
        self.assertIn('desktop_pss', m[target][0]['absent'])
        self.assertEqual(m[target][1]['real']['desktop_pss']['result'], 'over-budget')
        self.assertIn('actual_os_login', m[target][1]['absent'])
        self.assertIsNone(m[TARGETS[1]][0]['artifact_sha256'])
        self.assertIn('workspace', m[TARGETS[1]][0]['absent'])

"""Gate regression tests; no services, builds or measurements."""
import unittest

from gates import hosted_result


class Budgets(unittest.TestCase):
    def report(self, samples):
        return dict(host=dict(git_commit='rev', git_dirty=False), protocol=dict(authoritative=False, mode='phase1'),
                    samples=samples, summary=dict(budget_passed=True))

    def test_sub_rounding_absolute_overrun_fails_even_a_successful_quick_driver(self):
        sample = dict(warm=dict(cgroup_current_bytes=24 << 20, cgroup_peak_bytes=32 << 20))
        report = self.report([sample])
        self.assertTrue(hosted_result('phase1', report, 'rev', True)['passed'])
        sample['warm']['cgroup_peak_bytes'] += 1
        self.assertFalse(hosted_result('phase1', report, 'rev', True)['passed'])

    def test_restore_restart_does_not_erase_backup_peak(self):
        op = dict(cgroup_peak_bytes=2**20, cgroup_absolute_peak_bytes=3 * 2**20)
        sample = dict(idle=dict(cgroup_peak_bytes=4 * 2**20), export_json=op, restore=op,
                      backup=dict(op, cgroup_absolute_peak_bytes=33 * 2**20),
                      post_restore=dict(warm=dict(cgroup_current_bytes=6 * 2**20, cgroup_peak_bytes=8 * 2**20)))
        report = self.report([sample]); report['protocol']['mode'] = 'phase4'
        result = hosted_result('phase4', report, 'rev', True)
        self.assertEqual(result['peak_max_bytes'], 33 * 2**20)
        self.assertFalse(result['passed'])

    def test_quick_wrong_revision_or_partial_collections_cannot_satisfy_gate(self):
        doc = self.report([])
        for rev, quick in [('rev', False), ('another', True), ('rev', True)]:
            with self.subTest(rev=rev, quick=quick), self.assertRaises(ValueError):
                hosted_result('phase1', doc, rev, quick)


if __name__ == '__main__':
    unittest.main()

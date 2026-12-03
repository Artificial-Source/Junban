"""The product-only supervisor owns adopted helpers, never the QA driver."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/desktop-qa'))
import accounting


class AccountingTest(unittest.TestCase):
    def test_adopted_web_process_is_counted_but_driver_and_bus_are_not(self):
        # 5=driver, 6=private bus, 7=subreaper, 8=Junban, 9=network, 10=adopted web process.
        parents = {5: 1, 6: 5, 7: 5, 8: 7, 9: 8, 10: 7}
        self.assertEqual(accounting.descendants(7, parents), {8, 9, 10})

    def test_exact_pss_in_decimal_bytes(self):
        self.assertEqual(accounting.pss_bytes('Rss: 999 kB\nPss: 123 kB\nPss_Anon: 89 kB\n'), 125952)
        with self.assertRaises(ValueError):
            accounting.pss_bytes('Pss_Anon: 300 kB\n')

    def test_only_five_complete_pairs_can_produce_budget_result(self):
        samples = [dict(render={'bytes': 160000000}, settled={'bytes': p}, render_ns=i)
                   for i, p in enumerate([100000000, 151000000, 152000000, 153000000, 300000000])]
        with self.assertRaises(ValueError):
            accounting.summarize(samples[:4])
        summary = accounting.summarize(samples)
        self.assertEqual(summary['settled_bytes'], {'min': 100000000, 'median': 152000000, 'max': 300000000})
        self.assertTrue(summary['at_or_below_target'])
        samples[0]['settled']['bytes'] = samples[1]['settled']['bytes'] = 250_000_001
        self.assertFalse(accounting.summarize(samples)['at_or_below_target'])

"""Startup stages are stamped independently of the order in which they appear."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/desktop-qa'))
import stages


def after(polls, value):
    calls = []

    def probe():
        calls.append(None)
        return value if len(calls) > polls else None

    return probe, calls


class StagesTest(unittest.TestCase):
    def test_late_owner_record_does_not_hide_an_earlier_frame(self):
        owner, owner_calls = after(3, {'pid': 7})
        frame, frame_calls = after(0, 'window')
        values, stamps = stages.observe(dict(owner_record=owner, frame_mapped=frame), spawn_ns=0, interval=0)
        self.assertEqual(values, dict(owner_record={'pid': 7}, frame_mapped='window'))
        self.assertLess(stamps['frame_mapped'], stamps['owner_record'])
        # A met probe is never repeated, so its first success may act once (e.g. fix a viewport).
        self.assertEqual((len(owner_calls), len(frame_calls)), (4, 1))

    def test_timeout_names_only_the_missing_stage(self):
        with self.assertRaisesRegex(TimeoutError, r'not observed: first_row$'):
            stages.observe(dict(frame_mapped=lambda: 'window', first_row=lambda: None), spawn_ns=0, timeout=0, interval=0)


if __name__ == '__main__':
    unittest.main()

"""Startup stages are stamped when they happen, whatever order they come in and however slow another probe is."""
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/desktop-qa'))
import stages
from gi.repository import GLib


def after(seconds, value='ready'):
    due = time.monotonic() + seconds
    return (lambda: value if time.monotonic() >= due else None), due


class StagesTest(unittest.TestCase):
    def test_stamps_follow_the_stage_not_the_poll_and_keep_each_stage_independent(self):
        spawn = time.monotonic_ns()
        owner, owner_due = after(.09)
        frame, frame_due = after(.03)
        values, stamps, backed_up = stages.observe(spawn, dict(owner_record=owner, frame_mapped=frame),
                                                   backstop=dict(first_row=lambda: 'row'), grace=0)
        self.assertLess(stamps['frame_mapped'], stamps['owner_record'])
        for name, due in (('owner_record', owner_due), ('frame_mapped', frame_due)):
            lag = (spawn + stamps[name]) / 1e9 - due
            self.assertTrue(0 <= lag < .03, f'{name} stamped {lag * 1000:.1f} ms after it held')
        self.assertEqual((values['first_row'], backed_up), ('row', ['first_row']))

    def test_an_event_stamps_inside_its_callback_and_spares_the_backstop(self):
        spawn = time.monotonic_ns()
        backstop_calls = []

        def listen(mark):
            GLib.timeout_add(40, lambda: mark('first_row', 'node'))
            return lambda: None

        frame, _ = after(0)
        values, stamps, backed_up = stages.observe(
            spawn, dict(frame_mapped=frame), listen=listen,
            backstop=dict(first_row=lambda: backstop_calls.append(1)), grace=.2)
        self.assertEqual((values['first_row'], backed_up, backstop_calls), ('node', [], []))
        self.assertGreaterEqual(stamps['first_row'], 40e6)
        self.assertLess(stamps['first_row'], 70e6)

    def test_backstop_waits_out_its_grace_so_a_walk_cannot_delay_the_cheap_probes(self):
        walked = []

        def slow_walk():
            walked.append(time.monotonic())
            time.sleep(.05)
            return 'row'

        started = time.monotonic()
        owner, _ = after(.1)
        _, stamps, backed_up = stages.observe(time.monotonic_ns(), dict(owner_record=owner),
                                              backstop=dict(first_row=slow_walk), grace=.4)
        self.assertGreaterEqual(walked[0] - started, .4)
        self.assertLess(stamps['owner_record'], 150e6)
        self.assertEqual((len(walked), backed_up), (1, ['first_row']))

    def test_a_failing_probe_raises_instead_of_hanging(self):
        def broken():
            raise ValueError('boom')

        with self.assertRaisesRegex(ValueError, 'boom'):
            stages.observe(0, dict(frame_mapped=broken), timeout=5)

    def test_timeout_names_only_the_missing_stage(self):
        with self.assertRaisesRegex(TimeoutError, r'not observed: first_row$'):
            stages.observe(0, dict(frame_mapped=lambda: 'window'), backstop=dict(first_row=lambda: None), timeout=.05, grace=0)


if __name__ == '__main__':
    unittest.main()

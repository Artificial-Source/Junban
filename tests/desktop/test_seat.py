"""Fail closed without ever talking to a real compositor or profile."""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

QA = Path(__file__).resolve().parents[2] / 'scripts/desktop-qa'
sys.path.insert(0, str(QA))
import seat


class SeatTest(unittest.TestCase):
    def test_physical_measurement_requires_preseed_cli_before_launch(self):
        with tempfile.TemporaryDirectory() as home:
            (Path(home) / 'tray-ready').touch()
            result = subprocess.run([sys.executable, QA / 'linux.py', 'measure', '--binary', sys.executable,
                                     '--artifact', sys.executable, '--revision', '1' * 40,
                                     '--output', Path(home) / 'result.json'], capture_output=True, text=True,
                                    env={'HOME': home, 'PATH': os.defpath, 'JUNBAN_QA_HOME': home,
                                         'JUNBAN_QA_COMPOSITOR_RUNTIME': home, 'PYTHONDONTWRITEBYTECODE': '1'})
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('physical seat requires --seed-cli', result.stderr)

    def test_viewport_rejects_untargeted_selector(self):
        with patch.dict(os.environ, JUNBAN_QA_MONITOR='0'):
            with self.assertRaisesRegex(ValueError, 'invalid owned window'):
                seat.fixed_viewport({'pid': 101, 'address': 'active'})

    def test_powered_off_target_is_refused_without_dispatch(self):
        with patch.object(seat, 'compositor', return_value='[{"id":0,"dpmsStatus":false}]') as ctl:
            with self.assertRaisesRegex(RuntimeError, 'will not wake'):
                seat.powered_monitor(0)
            ctl.assert_called_once_with('-j', 'monitors')

    def test_locked_compositor_refuses_powered_measurement_and_window_capture(self):
        replies = {'monitors': '[{"id":0,"dpmsStatus":true}]', 'locked': '{"locked":true}'}
        with patch.object(seat, 'compositor', side_effect=lambda _, key: replies[key]):
            for action in (lambda: seat.powered_monitor(0), lambda: seat.own_windows(101)):
                with self.subTest(action=action), self.assertRaisesRegex(RuntimeError, 'locked'):
                    action()

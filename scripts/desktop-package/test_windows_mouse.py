import ctypes as c
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from windows_mouse import Input, Mouse, Point, click


class WindowsMouseTest(unittest.TestCase):
    def setUp(self):
        self.pid = 321
        self.hwnd = 1049264
        self.frame = b"1049264 -10 42 -1\r\n"
        self.events = []
        self.user = SimpleNamespace(
            GetWindowThreadProcessId=Mock(side_effect=self.owner),
            SetForegroundWindow=Mock(), GetForegroundWindow=Mock(return_value=self.hwnd),
            SetPhysicalCursorPos=Mock(return_value=True), GetPhysicalCursorPos=Mock(side_effect=self.cursor),
            WindowFromPhysicalPoint=Mock(return_value=9001), GetAncestor=Mock(return_value=self.hwnd),
            SendInput=Mock(side_effect=self.send),
        )
        self.clock = Mock(return_value=20)
        library = SimpleNamespace(user32=self.user, kernel32=SimpleNamespace(GetTickCount=self.clock))
        self.enterContext(patch("windows_mouse.c.windll", library, create=True))

    def owner(self, handle, out):
        self.assertEqual(handle, self.hwnd)
        c.cast(out, c.POINTER(c.c_uint32))[0] = self.pid
        return 1

    def cursor(self, out):
        c.cast(out, c.POINTER(Point))[0] = Point(-10, 42)
        return True

    def send(self, count, events, size):
        self.assertEqual(size, c.sizeof(Input))
        self.events.extend((event.kind, event.data.mouse.flags) for event in events[:count])
        return count

    def test_native_layout_and_event_pair_with_wrapping_tick(self):
        wide = c.sizeof(c.c_void_p) == 8
        self.assertEqual(Input.data.offset, 8 if wide else 4)
        self.assertEqual(Mouse.extra.offset, 24 if wide else 20)
        self.assertEqual(c.sizeof(Input), 40 if wide else 28)
        self.assertIsNone(click(self.pid, self.frame))
        self.assertEqual(self.events, [(0, 2), (0, 4)])
        self.user.GetAncestor.assert_called_once_with(9001, 2)
        self.assertEqual(self.user.GetWindowThreadProcessId.call_count, 2)
        self.assertEqual(self.user.GetForegroundWindow.call_count, 2)

    def test_refuses_stale_point_before_input(self):
        # Valid at the initial focus check, but stale immediately before SendInput.
        self.clock.side_effect = [20, 1001]
        self.assertEqual(click(self.pid, self.frame), "point became stale: age_ms=1002")
        self.user.SendInput.assert_not_called()

    def test_refuses_other_top_level_window_or_pid(self):
        self.user.GetAncestor.return_value = 44
        self.assertIn("physical hit target differs", click(self.pid, self.frame))
        self.user.GetAncestor.return_value = self.hwnd
        self.assertIn("point window owner mismatch", click(self.pid + 1, self.frame))
        self.user.SendInput.assert_not_called()

    def test_refuses_approximate_or_nonforeground_click(self):
        self.user.GetPhysicalCursorPos.side_effect = lambda out: True  # cursor did not reach the requested point
        self.assertEqual(click(self.pid, self.frame), "physical cursor is not at the point")
        self.user.GetPhysicalCursorPos.side_effect = self.cursor
        self.user.GetForegroundWindow.side_effect = [self.hwnd, 44]
        self.assertIn("foreground changed", click(self.pid, self.frame))
        self.user.SendInput.assert_not_called()

    def test_refuses_bad_frame_and_fails_on_partial_event_delivery(self):
        with self.assertRaisesRegex(RuntimeError, "invalid clickable point"):
            click(self.pid, b"coordinates 10 42 -1\n")
        with self.assertRaisesRegex(RuntimeError, "out-of-range clickable point"):
            click(self.pid, b"1049264 2147483648 42 -1\n")
        self.user.SendInput.side_effect = lambda *_: 1
        with self.assertRaisesRegex(RuntimeError, "did not send both"):
            click(self.pid, self.frame)

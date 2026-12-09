"""Send one native left-click to a fresh physical point from the UIA driver."""
import ctypes as c
import re


class Point(c.Structure):
    _fields_ = [("x", c.c_int32), ("y", c.c_int32)]


class Mouse(c.Structure):
    _fields_ = [("dx", c.c_int32), ("dy", c.c_int32), ("data", c.c_uint32),
                ("flags", c.c_uint32), ("time", c.c_uint32), ("extra", c.c_size_t)]


class Keyboard(c.Structure):
    _fields_ = [("key", c.c_uint16), ("scan", c.c_uint16), ("flags", c.c_uint32),
                ("time", c.c_uint32), ("extra", c.c_size_t)]


class Hardware(c.Structure):
    _fields_ = [("message", c.c_uint32), ("low", c.c_uint16), ("high", c.c_uint16)]


class InputData(c.Union):
    _fields_ = [("mouse", Mouse), ("keyboard", Keyboard), ("hardware", Hardware)]


class Input(c.Structure):
    _fields_ = [("kind", c.c_uint32), ("data", InputData)]


def click(pid, response):
    match = re.fullmatch(rb"([1-9][0-9]{0,19}) (-?[0-9]{1,10}) (-?[0-9]{1,10}) (-?[0-9]{1,10})\r?\n", response)
    if not match:
        raise RuntimeError("Windows UIA returned an invalid clickable point")
    hwnd, x, y, tick = map(int, match.groups())
    if hwnd >= 1 << (8 * c.sizeof(c.c_void_p)) or any(not -(1 << 31) <= n < 1 << 31 for n in (x, y, tick)):
        raise RuntimeError("Windows UIA returned an out-of-range clickable point")
    return send_click(pid, hwnd, Point(x, y), tick)


def send_click(pid, hwnd, point, tick):
    user = c.windll.user32
    kernel = c.windll.kernel32
    get_tick = kernel.GetTickCount
    get_tick.argtypes, get_tick.restype = (), c.c_uint32
    owner = user.GetWindowThreadProcessId
    owner.argtypes, owner.restype = (c.c_void_p, c.POINTER(c.c_uint32)), c.c_uint32
    focus = user.SetForegroundWindow
    focus.argtypes, focus.restype = (c.c_void_p,), c.c_int
    foreground = user.GetForegroundWindow
    foreground.argtypes, foreground.restype = (), c.c_void_p
    move = user.SetPhysicalCursorPos
    move.argtypes, move.restype = (c.c_int32, c.c_int32), c.c_int
    cursor = user.GetPhysicalCursorPos
    cursor.argtypes, cursor.restype = (c.POINTER(Point),), c.c_int
    hit = user.WindowFromPhysicalPoint
    hit.argtypes, hit.restype = (Point,), c.c_void_p
    root = user.GetAncestor
    root.argtypes, root.restype = (c.c_void_p, c.c_uint32), c.c_void_p
    send = user.SendInput
    send.argtypes, send.restype = (c.c_uint32, c.POINTER(Input), c.c_int), c.c_uint32

    def age():
        # The Windows millisecond clock is shared across processes and wraps at 32 bits.
        return (get_tick() - tick) & 0xffffffff

    measured_pid = c.c_uint32()
    if (elapsed := age()) > 1000:
        return f"point already stale: age_ms={elapsed}"
    if not owner(hwnd, c.byref(measured_pid)) or measured_pid.value != pid:
        return f"point window owner mismatch: expected_pid={pid} actual_pid={measured_pid.value}"
    focus(hwnd)
    if (active := foreground()) != hwnd:
        return f"foreground activation denied: target_hwnd={hwnd} foreground_hwnd={active}"
    if not move(point.x, point.y):
        return "physical cursor move failed"
    actual = Point()
    events = (Input * 2)(Input(0, InputData(mouse=Mouse(flags=2))),
                         Input(0, InputData(mouse=Mouse(flags=4))))
    if not cursor(c.byref(actual)) or (actual.x, actual.y) != (point.x, point.y):
        return "physical cursor is not at the point"
    measured_pid.value = 0
    if not owner(hwnd, c.byref(measured_pid)) or measured_pid.value != pid:
        return f"point window owner changed: expected_pid={pid} actual_pid={measured_pid.value}"
    if (active := foreground()) != hwnd:
        return f"foreground changed: target_hwnd={hwnd} foreground_hwnd={active}"
    if (elapsed := age()) > 1000:
        return f"point became stale: age_ms={elapsed}"
    window = hit(point)
    ancestor = root(window, 2) if window else None
    if ancestor != hwnd:
        return f"physical hit target differs: target_hwnd={hwnd} hit_hwnd={window} root_hwnd={ancestor}"
    if send(len(events), events, c.sizeof(Input)) != len(events):
        raise RuntimeError("Win32 SendInput did not send both mouse events")

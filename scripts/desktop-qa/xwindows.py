"""Native X11 window lookup for startup stamps: a few round trips, no subprocess."""
import ctypes
import os
from ctypes import POINTER, byref, c_char_p, c_int, c_long, c_ulong, c_void_p

x11 = ctypes.CDLL('libX11.so.6')
x11.XOpenDisplay.restype = c_void_p
x11.XOpenDisplay.argtypes = [c_char_p]
x11.XDefaultRootWindow.restype = c_ulong
x11.XDefaultRootWindow.argtypes = [c_void_p]
x11.XInternAtom.restype = c_ulong
x11.XInternAtom.argtypes = [c_void_p, c_char_p, c_int]
x11.XFree.argtypes = [c_void_p]
x11.XCloseDisplay.argtypes = [c_void_p]
x11.XGetWindowProperty.argtypes = [c_void_p, c_ulong, c_ulong, c_long, c_long, c_int, c_ulong, POINTER(c_ulong),
                                   POINTER(c_int), POINTER(c_ulong), POINTER(c_ulong), POINTER(c_void_p)]
# Xlib's default handler exits the process when a window dies between listing and reading it.
IGNORE_ERRORS = ctypes.CFUNCTYPE(c_int, c_void_p, c_void_p)(lambda display, event: 0)
x11.XSetErrorHandler(IGNORE_ERRORS)
IS_VIEWABLE = 2
ANY_TYPE = 0


class Attributes(ctypes.Structure):
    _fields_ = [('x', c_int), ('y', c_int), ('width', c_int), ('height', c_int), ('border_width', c_int),
                ('depth', c_int), ('visual', c_void_p), ('root', c_ulong), ('klass', c_int), ('bit_gravity', c_int),
                ('win_gravity', c_int), ('backing_store', c_int), ('backing_planes', c_ulong),
                ('backing_pixel', c_ulong), ('save_under', c_int), ('colormap', c_ulong), ('map_installed', c_int),
                ('map_state', c_int), ('all_event_masks', c_long), ('your_event_mask', c_long),
                ('do_not_propagate_mask', c_long), ('override_redirect', c_int), ('screen', c_void_p)]

x11.XGetWindowAttributes.argtypes = [c_void_p, c_ulong, POINTER(Attributes)]


class Windows:
    """One connection to the private display; use from a single thread."""

    def __init__(self):
        self.display = x11.XOpenDisplay(None)
        if not self.display:
            raise RuntimeError('cannot open ' + os.environ.get('DISPLAY', '(no DISPLAY)'))
        self.root = x11.XDefaultRootWindow(self.display)
        self.atoms = {n: x11.XInternAtom(self.display, n.encode(), 0)
                      for n in ('_NET_CLIENT_LIST', '_NET_WM_PID', '_NET_WM_NAME', 'UTF8_STRING')}

    def close(self):
        x11.XCloseDisplay(self.display)

    def _property(self, window, name, count):
        kind, fmt, n, rest, data = c_ulong(), c_int(), c_ulong(), c_ulong(), c_void_p()
        status = x11.XGetWindowProperty(self.display, window, self.atoms[name], 0, count, 0, ANY_TYPE, byref(kind),
                                        byref(fmt), byref(n), byref(rest), byref(data))
        if status != 0 or not data.value:
            return fmt.value, []
        try:
            if fmt.value == 8:
                return 8, [ctypes.string_at(data.value, n.value)]
            # Xlib returns format 32 as an array of C longs.
            return fmt.value, list(ctypes.cast(data.value, POINTER(c_ulong))[:n.value])
        finally:
            x11.XFree(data)

    def clients(self):
        return self._property(self.root, '_NET_CLIENT_LIST', 1024)[1]

    def find(self, pid, title):
        """The first managed window of `pid` titled exactly `title` that is mapped, else None."""
        for window in self.clients():
            owner = self._property(window, '_NET_WM_PID', 1)[1]
            if owner != [pid]:
                continue
            name = self._property(window, '_NET_WM_NAME', 256)[1]
            if name != [title.encode()]:
                continue
            attributes = Attributes()
            if x11.XGetWindowAttributes(self.display, window, byref(attributes)) and attributes.map_state == IS_VIEWABLE:
                return window
        return None

"""User-facing Linux UI only: WebKit's exported accessibility tree and X11 input."""
import subprocess
import time

import gi

gi.require_version('Atspi', '2.0')
from gi.repository import Atspi, GLib


def out(*args, check=True):
    return subprocess.run(args, check=check, stdout=subprocess.PIPE, text=True, timeout=12).stdout.strip()


def until(label, predicate, timeout=15):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = predicate()
        if value:
            return value
        time.sleep(.05)
    raise TimeoutError(label)


def windows(title):
    import re
    return out('xdotool', 'search', '--onlyvisible', '--name', '^' + re.escape(title) + '$', check=False).splitlines()


def walk(root=None):
    # The private bus contains only our one product plus the display services.
    while GLib.MainContext.default().pending():
        GLib.MainContext.default().iteration(False)
    todo = [Atspi.get_desktop(0) if root is None else root]
    while todo:
        obj = todo.pop()
        if obj is None:
            continue
        try:
            yield obj
            todo.extend(obj.get_child_at_index(i) for i in reversed(range(obj.get_child_count())))
        except GLib.Error:  # WebKit replaced the document/window while traversing.
            continue


def on_screen(node):
    rect = node.get_extents(Atspi.CoordType.SCREEN)
    return (rect.width > 0 and rect.height > 0 and 0 <= rect.x + rect.width // 2 < 1440
            and 0 <= rect.y + rect.height // 2 < 1000 and node.get_state_set().contains(Atspi.StateType.SHOWING))


def announced(stage, label, visible=on_screen):
    """An event source for stages.observe: stamp `stage` when AT-SPI announces the control `label` as visible."""
    kinds = ('object:children-changed:add', 'object:state-changed:showing')

    def listen(mark):
        def heard(event):
            try:
                node = event.any_data if event.type.startswith('object:children-changed') else event.source
                if isinstance(node, Atspi.Accessible) and node.get_name() == label and visible(node):
                    mark(stage, node)
            except GLib.Error:
                pass  # The node went away while it was read; a later event or the backstop sees it.
        listener = Atspi.EventListener.new(heard)
        for kind in kinds:
            listener.register(kind)

        def stop():
            for kind in kinds:
                listener.deregister(kind)
        return stop
    return listen


def find(name=None, role=None, prefix=False, onscreen=True, root=None):
    # at-spi2 2.60 renamed the English role from "push button" to "button".
    if role in ('push button', 'button'):
        role = Atspi.role_get_name(Atspi.Role.PUSH_BUTTON)
    for node in walk():
        try:
            if role and node.get_role_name() != role:
                continue
            if name is not None:
                label = node.get_name() or ''
                # WebKit exposes paragraph/status content through Atspi.Text,
                # not its accessible name. Never read the value of an input.
                if not label and node.get_role_name() in ('paragraph', 'text', 'static', 'status bar', 'section'):
                    iface = node.get_text_iface()
                    if iface:
                        label = Atspi.Text.get_text(iface, 0, min(Atspi.Text.get_character_count(iface), 512)) or ''
                if not (label.startswith(name) if prefix else label == name):
                    continue
            if root is not None:
                ancestor = node.get_parent()
                while ancestor is not None and ancestor != root:
                    ancestor = ancestor.get_parent()
                if ancestor is None:
                    continue
            if onscreen and not on_screen(node):
                continue
            return node
        except GLib.Error:
            continue
    return None


def observe(name=None, **kwargs):
    return until('accessible visible control: ' + str((name, kwargs.get('role'))), lambda: find(name, **kwargs))


def click_node(node):
    if node.get_component_iface() is None:
        raise RuntimeError('control has no screen coordinates')
    node.scroll_to(Atspi.ScrollType.ANYWHERE)
    rect = node.get_extents(Atspi.CoordType.SCREEN)
    x, y = rect.x + rect.width // 2, rect.y + rect.height // 2
    if not (0 <= x < 1440 and 0 <= y < 1000):
        raise ValueError(f'control outside test display: {x}, {y}')
    out('xdotool', 'mousemove', str(x), str(y), 'click', '1')


def click(name, role=None, **kwargs):
    click_node(observe(name, role=role, onscreen=False, **kwargs))


def key(*keys):
    out('xdotool', 'key', '--clearmodifiers', *keys)


def type_text(text):
    out('xdotool', 'type', '--clearmodifiers', '--delay', '3', '--', text)


def task(title):
    # Today/Inbox inline task field. Confirm a committed task row, not typed input.
    entry = observe(role='entry')
    click_node(entry)
    type_text(title)
    key('Return')
    return observe('Complete task: ' + title)


def main_window(pid):
    ids = out('xdotool', 'search', '--onlyvisible', '--all', '--pid', str(pid), '--name', '^Junban$', check=False).splitlines()
    return ids[0] if ids else None


def geometry(window):
    return out('xdotool', 'getwindowgeometry', '--shell', window)


def visible_row(title):
    return find('Complete task: ' + title)


def capture_exists(pid):
    return bool(out('xdotool', 'search', '--all', '--pid', str(pid), '--name', '^Junban Quick Capture$', check=False))

"""Black-box check that Today follows command-line changes live without moving focus or scroll.

Uses only AT-SPI, X11 input and the Junban CLI. Run inside scripts/desktop-qa/x11-session.sh.
"""
import argparse
from datetime import date
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'scripts' / 'desktop-qa'))
import access as ui
from gi.repository import Atspi


def focused():
    for node in ui.walk():
        try:
            if node.get_state_set().contains(Atspi.StateType.FOCUSED) and node.get_role_name() == 'check box':
                return node
        except Exception:
            continue
    return None


def top(node):
    return node.get_extents(Atspi.CoordType.SCREEN).y


def check(native, cli, profile):
    def task(*args):
        output = subprocess.check_output([cli, '--data-dir', profile, '--json', 'task', *args], timeout=20)
        return json.loads(output)

    today = str(date.today())
    ids = {}
    for n in range(1, 31):
        title = f'Task {n:02}'
        task('add', title, '--due-date', today)
        ids[title] = task('list', '--search', title)['tasks'][0]['id']
    app = subprocess.Popen([native, '--data-dir', profile])
    try:
        main = ui.observe('Junban', role='frame', onscreen=False)
        window = ui.until('main window', lambda: ui.windows('Junban'))[0]
        ui.out('xdotool', 'windowsize', window, '900', '600')
        ui.observe('Complete task: Task 01', role='check box', root=main)

        # Scroll the list with the mouse wheel until Task 20 is on screen, then give it keyboard focus.
        # A virtualised list only builds the rows in view, so Tab alone cannot walk past the bottom edge.
        ui.out('xdotool', 'windowfocus', window)
        tasks = ui.observe('Tasks', role='list box', root=main, onscreen=False)
        rect = tasks.get_extents(Atspi.CoordType.SCREEN)
        ui.out('xdotool', 'mousemove', str(rect.x + rect.width // 2), str(rect.y + rect.height // 2))
        target = 'Complete task: Task 20'
        for _ in range(40):
            if ui.find(target, role='check box', root=main) is not None:
                break
            ui.out('xdotool', 'click', '--repeat', '3', '--delay', '30', '5')
            time.sleep(.2)
        else:
            raise AssertionError('Task 20 never scrolled into view')
        node = ui.observe(target, role='check box', root=main)
        assert node.get_component_iface().grab_focus(), 'focus refused'
        ui.until('Task 20 focused', lambda: (focused() or main).get_name() == target)
        assert ui.find('Complete task: Task 01', role='check box', root=main) is None, 'list did not scroll'
        before = top(focused())
        print(f'Focused {target} after scrolling; row top at {before}px.')

        # Another client changes rows around the focused one.
        task('edit', ids['Task 19'], '--title', 'Task 19 renamed elsewhere')
        task('edit', ids['Task 20'], '--title', 'Task 20 renamed elsewhere')
        task('complete', ids['Task 23'])
        task('add', 'Added elsewhere', '--due-date', today)
        ui.until('rename shown live', lambda: ui.find('Complete task: Task 19 renamed elsewhere', role='check box', root=main))
        ui.until('completion shown live', lambda: ui.find('Complete task: Task 23', role='check box', root=main, onscreen=False) is None)
        ui.until('focused row renamed live', lambda: (focused() or main).get_name() == 'Complete task: Task 20 renamed elsewhere')
        after = top(focused())
        assert after == before, f'focused row moved from {before}px to {after}px'
        print('Rename, completion and addition from the CLI appeared live; focus and scroll did not move.')

        # A change above the focused row shifts it by whole rows but keeps the focus on it.
        task('edit', ids['Task 02'], '--title', 'Task 02 renamed elsewhere')
        task('complete', ids['Task 03'])
        ui.until('removal above shown live', lambda: ui.find('Complete task: Task 03', role='check box', root=main, onscreen=False) is None)
        node = ui.until('focus kept', focused)
        assert node.get_name() == 'Complete task: Task 20 renamed elsewhere', node.get_name()
        print(f'A completion above kept focus on the same task; row top now {top(node)}px.')
    finally:
        app.terminate()
        app.wait(timeout=10)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('native', type=Path)
    parser.add_argument('cli', type=Path)
    args = parser.parse_args()
    if os.environ.get('JUNBAN_QA_HOME') != str(Path.home()) or os.environ.get('WAYLAND_DISPLAY'):
        parser.error('Run inside scripts/desktop-qa/x11-session.sh, never against your display or data.')
    with tempfile.TemporaryDirectory(dir=Path.home()) as work:
        check(args.native.resolve(), args.cli.resolve(), Path(work) / 'profile')

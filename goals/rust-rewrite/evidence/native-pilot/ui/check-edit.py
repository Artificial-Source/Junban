"""Black-box regression for a stale title editor, using only AT-SPI and Junban CLI."""
import argparse
from datetime import date
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[5]
sys.path.insert(0, str(ROOT / 'scripts' / 'desktop-qa'))
import access as ui
from gi.repository import Atspi


def activate(node):
    action = node.get_action_iface()
    click = next(i for i in range(action.get_n_actions()) if action.get_action_name(i) == 'click')
    assert action.do_action(click), node.get_name()


def check(native, cli, profile):
    def task(*args):
        return json.loads(subprocess.check_output([cli, '--data-dir', profile, '--json', 'task', *args], timeout=10))

    task('add', 'Original title', '--due-date', str(date.today()))
    task('add', 'Other task', '--due-date', str(date.today()))
    task_id = task('list', '--search', 'Original title')['tasks'][0]['id']
    app = subprocess.Popen([native, '--data-dir', profile])
    try:
        main = ui.observe('Junban', role='frame', onscreen=False)

        def control(name, role='button'):
            return ui.observe(name, role=role, root=main, onscreen=False)

        window = ui.until('main window', lambda: ui.windows('Junban'))[0]
        # A hidden About panel once capped Today at the width of its 300px badge.
        ui.out('xdotool', 'windowsize', window, '1200', '800')
        tasks = control('Tasks', 'list box')
        ui.until('room for full task titles', lambda: tasks.get_extents(Atspi.CoordType.WINDOW).width >= 800)
        ui.out('xdotool', 'windowsize', window, '620', '700')
        activate(control('Edit title: Original title'))
        entry = control('Task title', 'entry')
        assert entry.get_editable_text_iface().set_text_contents('My local title')
        assert not control('Edit title: Other task').get_state_set().contains(Atspi.StateType.ENABLED)

        # A CLI edit alone doesn't replace the visible model. A successful capture does.
        task('edit', task_id, '--title', 'Newer title')
        ui.key('ctrl+shift+space')
        ui.until('capture mapped', lambda: ui.windows('Quick Capture'))
        ui.type_text('Refresh the list today')
        ui.key('Return')
        control('Edit title: Newer title')
        activate(control('Save'))
        ui.until('error announced', lambda: any(
            node.get_role_name() == 'label' and any(term in (node.get_name() or '').lower() for term in ('revision', 'changed'))
            for node in ui.walk()))
        assert Atspi.Text.get_text(control('Task title', 'entry'), 0, -1) == 'My local title'
        assert task('get', task_id)['title'] == 'Newer title'
        activate(control('Cancel'))
        ui.until('focus returned to visible Add task', lambda: ui.observe('Add task', role='button', root=main)
                 .get_state_set().contains(Atspi.StateType.FOCUSED))
        print('Concurrent title preserved, unsaved draft retained, focus restored at 620px.')
    finally:
        app.terminate()
        app.wait(timeout=10)


def check_capture_scale(native, work):
    panel = list(map(int, ui.out('xdotool', 'getdisplaygeometry').split()))
    previous = None
    for scale in (1, 2):
        subprocess.run(['xrdb', '-merge'], input=f'Xft.dpi: {96 * scale}\n'.encode(), check=True)
        env = os.environ | {'WINIT_X11_SCALE_FACTOR': str(scale), 'GDK_SCALE': str(scale)}
        env.pop('SLINT_SCALE_FACTOR', None)
        app = subprocess.Popen([native, '--data-dir', work / f'density-{scale}'], env=env)
        try:
            ui.until('workspace mapped', lambda: ui.windows('Junban'))
            ui.key('ctrl+shift+space')
            window = ui.until('capture mapped', lambda: ui.windows('Quick Capture'))[0]
            entry = ui.observe('Task', role='entry', onscreen=False)
            ui.until('capture ready for typing', lambda: entry.get_state_set().contains(Atspi.StateType.FOCUSED))
            ui.type_text('Density check')
            ui.until('input accepted', lambda: Atspi.Text.get_text(entry, 0, -1) == 'Density check')
            geometry = dict(line.split('=') for line in ui.geometry(window).splitlines())
            size = tuple(int(geometry[k]) for k in ('WIDTH', 'HEIGHT'))
            if previous is not None:
                assert size == tuple(n * 2 for n in previous), (size, previous)
            for axis, extent, coordinate in zip(panel, size, ('X', 'Y')):
                assert abs(int(geometry[coordinate]) - (axis - extent) // 2) <= 2, geometry
            previous = size
        finally:
            app.terminate()
            app.wait(timeout=10)
    print('Capture remains centered, doubles both physical dimensions, and accepts keyboard input at 2×.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('native', type=Path)
    parser.add_argument('cli', type=Path)
    args = parser.parse_args()
    if os.environ.get('JUNBAN_QA_HOME') != str(Path.home()) or os.environ.get('WAYLAND_DISPLAY'):
        parser.error('Run inside scripts/desktop-qa/x11-session.sh, never against your display or data.')
    with tempfile.TemporaryDirectory(dir=Path.home()) as work:
        check(args.native.resolve(), args.cli.resolve(), Path(work) / 'profile')
        check_capture_scale(args.native.resolve(), Path(work))

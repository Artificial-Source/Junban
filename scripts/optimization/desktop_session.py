"""Inner AT-SPI observer. Invoke desktop.py, not this file, from the host."""
import argparse
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import time

from desktop import sequence
from desktop_env import QA
from desktop_idle import idle

sys.path.insert(0, str(QA))
import access as ui
import accounting
import linux
import tray

WORK = 'Measurement persimmon'
CAPTURE = 'Capture kumquat'


def search(title):
    # Today is paginated: the committed task need not be among its first 100.
    # Read it in the rendered search results, not back out of an input or SQLite.
    ui.key('ctrl+k')
    ui.observe('Search tasks', role='combo box')
    ui.type_text(title)
    results = ui.observe('Search results', role='list box')
    ui.observe(title, prefix=True, root=results)
    ui.key('Escape')
    ui.observe('Today', role='heading')


def sample(arm, pair, binary, persona, seconds):
    with tempfile.TemporaryDirectory() as tmp:
        profile = Path(tmp)
        shutil.copytree(persona / 'profile', profile / 'data/junban')
        config = profile / 'config'
        config.mkdir()
        os.environ['XDG_CONFIG_HOME'] = str(config)
        with linux.launch(binary, profile=profile) as (guard, receipt):
            pid = receipt['pid']
            window = ui.until('visible product window', lambda: ui.main_window(pid))
            ui.observe('Today', role='heading')
            row = ui.observe('Complete task: ', prefix=True)
            observed = time.monotonic_ns()
            render = accounting.snapshot(guard.pid, pid)
            linux.require(linux.runtime(profile / 'data', pid), 'wrong profile owner')
            linux.require(not ui.capture_exists(pid), 'capture open at first render')
            geometry = dict(line.split('=', 1) for line in ui.geometry(window).splitlines())
            viewport = [int(geometry[k]) for k in ('WIDTH', 'HEIGHT')]
            witness = row.get_name()
            ui.click('Task', role='entry')
            ui.type_text(WORK)
            ui.key('Return')
            search(WORK)
            time.sleep(linux.SETTLE)
            ui.observe('Complete task: ', prefix=True)
            linux.require(not ui.capture_exists(pid), 'capture open at settlement')
            settled = accounting.snapshot(guard.pid, pid)
            activity = idle(guard.pid, pid, settled, seconds, accounting.snapshot)
            linux.require(ui.main_window(pid) and not ui.capture_exists(pid), 'workspace changed during idle')
            ui.until('tray registered', tray.menu)
            tray.menu('Hide Junban')
            ui.until('main hidden', lambda: not ui.main_window(pid))
            start = time.monotonic_ns()
            tray.menu('Show Junban')
            ui.until('main restored', lambda: ui.main_window(pid))
            ui.observe(witness)
            tray_show = (time.monotonic_ns() - start) / 1e6
            start = time.monotonic_ns()
            tray.menu('Quick Capture')
            frame = ui.observe('Junban Quick Capture', role='frame')
            ui.observe('Task', role='entry', root=frame)
            capture_open = (time.monotonic_ns() - start) / 1e6
            # Witness autofocus + a durable save; do not click the field.
            ui.type_text(CAPTURE)
            ui.key('Return')
            ui.until('capture hidden after submission', lambda: not ui.windows('Junban Quick Capture'))
            tray.menu('Show Junban')
            ui.until('main after capture', lambda: ui.main_window(pid))
            search(CAPTURE)
            linux.quit_app(guard)
        linux.require(not linux.runtime(profile / 'data'), 'owner metadata survived Quit')
    return dict(arm=arm, pair=pair, pid=pid, viewport=viewport, first_row=witness,
                launch_ms=(observed - receipt['spawn_ns']) / 1e6, render=render, settled=settled,
                tray_show_ms=tray_show, capture_open_ms=capture_open, idle=activity)


def main():
    linux.require(Path.home() == Path(os.environ['JUNBAN_QA_HOME']) and (Path.home() / 'tray-ready').is_file()
                  and os.environ.get('XDG_CURRENT_DESKTOP') == 'OPENBOX' and os.environ.get('GDK_BACKEND') == 'x11'
                  and not os.environ.get('WAYLAND_DISPLAY'), 'private Xvfb only')
    config = json.loads(Path(sys.argv[1]).read_bytes())
    variants = {k: argparse.Namespace(binary=Path(v['binary']), artifact=Path(v['artifact']), revision=v['revision'])
                for k, v in config['variants'].items()}
    secs = 2 if config['quick'] else 600
    renderer = None
    if shutil.which('glxinfo'):
        probe = subprocess.run(['glxinfo', '-B'], text=True, capture_output=True, timeout=15)
        renderer = next((s.partition(':')[2].strip() for s in probe.stdout.splitlines() if 'OpenGL renderer string:' in s), None)
    report = dict(classification='not-evidence' if config['quick'] or config['count'] < 5 else 'private Xvfb; not a physical-seat gate',
                  command=config['command'], persona=config['info'], artifacts={k: linux.installed(v) for k, v in variants.items()},
                  host=dict(kernel=platform.release(), os=platform.freedesktop_os_release()['PRETTY_NAME'],
                            webkit=ui.out('dpkg-query', '-W', '-f=${Version}', 'libwebkit2gtk-4.1-0'),
                            xvfb=ui.out('dpkg-query', '-W', '-f=${Version}', 'xvfb'), glx_renderer=renderer,
                            display='private Xvfb/Openbox 1440x1000@96dpi scale=1; GLX renderer is not proof of WebKit acceleration'),
                  protocol=dict(settle_seconds=linux.SETTLE, idle_seconds=secs, poll_ms=50,
                                cache='fresh stopped profile copy and WebKit cache; OS page cache retained',
                                latency='monotonic to observed AT-SPI ready control, includes driver traversal and 50ms polling',
                                idle='visible settled Today, capture unopened, no UI polling; proc deltas of identical surviving PID/TID + starttime only; misses short-lived tasks',
                                wakeups='voluntary switches are a sleep/wake proxy, not hardware wakeups; optional kernel sched wakeups/perf sched_wakeup measure scheduler events'),
                  samples=[])
    dest = Path(config['dest']) / 'desktop.json'
    for pair, arm in sequence(list(variants), config['count']):
        item = sample(arm, pair, variants[arm].binary, Path(config['persona']), secs)
        if report['samples'] and item['viewport'] != report['samples'][0]['viewport']:
            raise RuntimeError('main viewport changed across samples')
        report['samples'].append(item)
        dest.write_text(json.dumps(report, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    main()

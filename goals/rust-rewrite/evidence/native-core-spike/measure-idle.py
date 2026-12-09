"""Settled memory and idle CPU of native binaries, alternating arms, in a private X11 session.

Each launch opens a fresh copy of the seeded profile, waits for the first task to be reachable through
AT-SPI, lets the process settle, then reads PSS and the process's CPU ticks over an idle window.
Run inside scripts/desktop-qa/x11-session.sh.
"""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'scripts' / 'desktop-qa'))
import access as ui

HZ = os.sysconf('SC_CLK_TCK')


def ticks(pid):
    fields = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
    return int(fields[11]) + int(fields[12])


def pss(pid):
    text = Path(f'/proc/{pid}/smaps_rollup').read_text()
    return {k: int(re.search(rf'(?m)^{k}:\s+(\d+) kB$', text)[1]) * 1024 for k in ('Pss', 'Pss_Anon', 'Pss_File', 'Pss_Shmem')}


def launch(arm, binary, seed, settle, idle):
    with tempfile.TemporaryDirectory(dir=os.environ['TMPDIR']) as work:
        profile = Path(work) / 'profile'
        shutil.copytree(seed, profile)
        start = time.monotonic_ns()
        app = subprocess.Popen([binary, '--data-dir', profile])
        try:
            ui.until('first task', lambda: ui.find('Complete task: ', role='check box', prefix=True, onscreen=False), timeout=30)
            first_task_ms = (time.monotonic_ns() - start) / 1e6
            time.sleep(settle)
            memory = pss(app.pid)
            before, t0 = ticks(app.pid), time.monotonic()
            time.sleep(idle)
            after, t1 = ticks(app.pid), time.monotonic()
            threads = len(list(Path(f'/proc/{app.pid}/task').iterdir()))
            return {
                'arm': arm,
                'first_task_ms_atspi': round(first_task_ms, 1),
                'pss_mb': round(memory['Pss'] / 1e6, 2),
                'pss_anon_mb': round(memory['Pss_Anon'] / 1e6, 2),
                'idle_s': round(t1 - t0, 1),
                'idle_cpu_s': (after - before) / HZ,
                'idle_cpu_s_per_600s': round((after - before) / HZ * 600 / (t1 - t0), 3),
                'threads': threads,
            }
        finally:
            app.terminate()
            app.wait(timeout=15)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--arm', action='append', required=True, help='name=path to a junban-native binary')
    parser.add_argument('--profile', type=Path, required=True)
    parser.add_argument('--rounds', type=int, default=2)
    parser.add_argument('--settle', type=int, default=10)
    parser.add_argument('--idle', type=int, default=180)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if os.environ.get('JUNBAN_QA_HOME') != str(Path.home()) or os.environ.get('WAYLAND_DISPLAY'):
        parser.error('Run inside scripts/desktop-qa/x11-session.sh, never against your display or data.')
    arms = [a.split('=', 1) for a in args.arm]
    samples = []
    for round_ in range(args.rounds):
        for name, binary in arms:
            sample = launch(name, binary, args.profile, args.settle, args.idle)
            samples.append(sample)
            print(json.dumps(sample), flush=True)
    args.output.write_text(json.dumps(samples, indent=2) + '\n')

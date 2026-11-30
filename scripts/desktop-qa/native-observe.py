"""Read a task control in an already running, installed macOS/Windows window (not HTTP)."""
import argparse
import hashlib
import json
import platform
import subprocess
import sys
import time
from pathlib import Path


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def observe(a):
    here = Path(__file__).resolve().parent
    if sys.platform == 'darwin':
        actual = subprocess.check_output(['ps', '-p', str(a.pid), '-o', 'comm='], text=True).strip()
        cmd = ['swift', here / 'workspace-ax.swift', str(a.pid), a.task_title]
    elif sys.platform == 'win32':
        shell = ['powershell', '-NoProfile', '-NonInteractive']
        actual = subprocess.check_output(shell + ['-Command', f'(Get-Process -Id {a.pid}).Path'], text=True).strip()
        cmd = shell + ['-File', here / 'workspace-uia.ps1', '-AppPid', str(a.pid), '-TaskTitle', a.task_title]
    else:
        raise ValueError('use linux.py lifecycle on Linux')
    if not Path(actual).samefile(a.binary):
        raise ValueError('PID does not belong to specified installed executable')
    started = time.monotonic_ns()
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
    elapsed_ms = (time.monotonic_ns() - started) // 1_000_000
    if p.returncode:
        raise RuntimeError((p.stderr or 'native task not observed').strip()[-550:])
    witness = p.stdout.strip()
    if sys.platform == 'win32':
        if not (witness.isascii() and witness.isdecimal() and int(witness) > 0):
            raise ValueError('task witness did not supply a valid window handle')
        return {'window_handle': int(witness), 'uia_elapsed_ms': elapsed_ms}
    if witness != 'observed workspace task control':
        raise RuntimeError('native task not observed')
    return {}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ['binary', 'artifact', 'output']:
        parser.add_argument('--' + key, type=Path, required=True)
    parser.add_argument('--pid', type=int, required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--task-title', required=True, help='synthetic task expected in current view')
    a = parser.parse_args()
    report = dict(schema=1, platform=sys.platform, machine=platform.machine(), os=platform.platform(),
                  revision=a.revision, artifact_sha256=sha(a.artifact), binary_sha256=sha(a.binary), pid=a.pid,
                  probe='task control in installed workspace via OS accessibility', classification='absent')
    try:
        report.update(observe(a))
        report['classification'] = 'real'
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as exc:
        report['reason'] = str(exc)
    a.output.parent.mkdir(parents=True, exist_ok=True)
    a.output.write_text(json.dumps(report, indent=2) + '\n')
    return 0 if report['classification'] == 'real' else 3


if __name__ == '__main__':
    sys.exit(main())

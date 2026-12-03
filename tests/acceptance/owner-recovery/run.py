"""Run the Linux owner recovery witness on supplied binaries. Never builds or installs."""

import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('server', 'cli', 'mcp', 'web-dir', 'scratch'):
        parser.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args()
    if sys.platform != 'linux':
        parser.error('this resource sample requires Linux /proc')
    binaries = [p.resolve(strict=True) for p in (args.server, args.cli, args.mcp)]
    web = args.web_dir.resolve(strict=True)
    if not (web / 'index.html').is_file():
        parser.error('--web-dir needs the matching built index.html')
    args.scratch.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='owner-recovery-', dir=args.scratch.resolve()) as root:
        env = {k: v for k, v in os.environ.items() if not k.startswith('JUNBAN_')}
        env.update(HOME=root, XDG_DATA_HOME=root, TMPDIR=root, NO_PROXY='*', no_proxy='*')
        # All clients, owners and their children inherit this private process group.
        # Check before cleanup; killing a leftover must never turn a failure into a pass.
        worker = subprocess.Popen(
            [sys.executable, '-B', Path(__file__).resolve().with_name('scenario.py'), *binaries, web],
            cwd=root, env=env, stdin=subprocess.DEVNULL, start_new_session=True,
        )
        try:
            status = worker.wait(timeout=180)
        finally:
            try:
                os.killpg(worker.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            else:
                worker.wait(timeout=5)
                raise RuntimeError('owner recovery exceeded its deadline or left a process running')
        if status:
            raise SystemExit(status)
        report = json.loads((Path(root) / 'result.json').read_bytes())
        report['process_group_empty'] = True
        print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()

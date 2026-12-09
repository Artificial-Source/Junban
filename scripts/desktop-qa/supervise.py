"""Linux subreaper for an installed product tree or one disposable X11 session."""
import ctypes
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path


def finish_session():
    # The private bus and Xvfb wrapper have exited. Only orphans from that
    # session can become our children; never discover daemons by name or UID.
    children = Path('/proc/thread-self/children')
    for sig, seconds in ((signal.SIGTERM, 2), (signal.SIGKILL, 2)):
        deadline = time.monotonic() + seconds
        attempted = set()
        denied = set()
        while time.monotonic() < deadline:
            try:
                while (pid := os.waitpid(-1, os.WNOHANG)[0]):
                    attempted.discard(pid)
                    denied.discard(pid)
            except ChildProcessError:
                return
            # No other thread calls waitpid: each PID stays ours (possibly a
            # zombie) until the next reap, including children adopted mid-drain.
            for pid in map(int, children.read_text().split()):
                if pid not in attempted:
                    try:
                        os.kill(pid, sig)
                    except PermissionError:
                        # An adopted privileged helper may exit on its own as
                        # the private bus shuts down. It must still be reaped.
                        denied.add(pid)
                    attempted.add(pid)
            time.sleep(.025)
    try:
        while os.waitpid(-1, os.WNOHANG)[0]:
            pass
    except ChildProcessError:
        return
    remaining = {int(pid) for pid in children.read_text().split()}
    raise RuntimeError(f'private session children survived teardown: {sorted(remaining)}; '
                       f'SIGKILL denied for {sorted(remaining & denied)}')


def main():
    fd, *command = sys.argv[1:]
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) < 0:  # PR_SET_CHILD_SUBREAPER
        raise OSError(ctypes.get_errno(), 'prctl(PR_SET_CHILD_SUBREAPER)')
    if fd == '--session':
        code = subprocess.run(command).returncode
        try:
            finish_session()
        except (OSError, RuntimeError) as exc:
            print(f'private desktop teardown: {exc}', file=sys.stderr)
            code = code or 1
        return code if code >= 0 else 128 - code
    with os.fdopen(int(fd), 'w') as receipt:
        start = time.monotonic_ns()
        app = subprocess.Popen(command)
        json.dump({'pid': app.pid, 'spawn_ns': start}, receipt)
    code = app.wait()
    while True:
        try:
            os.wait()
        except ChildProcessError:
            return code


if __name__ == '__main__':
    sys.exit(main())

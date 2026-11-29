"""One initial app child, including its adopted children after restart/parent exit."""
import ctypes
import json
import os
import subprocess
import sys
import time


def main():
    fd, *command = sys.argv[1:]
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) < 0:  # PR_SET_CHILD_SUBREAPER
        raise OSError(ctypes.get_errno(), 'prctl(PR_SET_CHILD_SUBREAPER)')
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

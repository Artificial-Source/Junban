"""Refuse to open the keys if any dependency process outlives preparation (Linux)."""

import ctypes
import os
from pathlib import Path
import subprocess
import sys


def main():
    # Orphans, even those in a new session, are reparented here instead of to init.
    pr_set_child_subreaper = 36
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(pr_set_child_subreaper, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "Cannot supervise preparation processes")
    result = subprocess.run(sys.argv[1:], check=False)
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return result.returncode
        if pid == 0:
            children = Path(f"/proc/self/task/{os.getpid()}/children").read_text().strip()
            sys.exit(f"Preparation left live processes (PIDs: {children}). Stop them before retrying. No keys were opened.")


if __name__ == "__main__":
    sys.exit(main())

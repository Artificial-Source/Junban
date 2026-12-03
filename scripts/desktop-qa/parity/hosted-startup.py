"""A missing Chromium installation must not leave an owner or private profile behind."""

import os
from pathlib import Path
import signal
import subprocess
import tempfile

with tempfile.TemporaryDirectory(dir=os.environ["R1_RUN"]) as tmp:
    env = dict(os.environ, TMPDIR=tmp, R1_RUN=tmp, PLAYWRIGHT_BROWSERS_PATH=f"{tmp}/missing")
    driver = subprocess.Popen(
        ["node", Path(__file__).with_name("hosted.mjs")],
        env=env,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        _, error = driver.communicate(timeout=20)
        assert driver.returncode and "Executable doesn't exist" in error, error
        assert not list(Path(tmp).glob("junban-e2e-*")), "owner profile survived failed startup"
        try:
            os.killpg(driver.pid, 0)
        except ProcessLookupError:
            pass
        else:
            raise AssertionError("owner process survived failed startup")
    finally:
        # Keep the test itself leak-free even on a broken driver.
        try:
            os.killpg(driver.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        driver.wait()

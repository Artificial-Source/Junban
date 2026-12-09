"""Regression: a helper with a new session and a dead parent is still in the product inventory."""
import json
import multiprocessing
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[2] / 'scripts/desktop-qa'
sys.path.insert(0, str(TOOLS))
import accounting
import supervise


@unittest.skipUnless(sys.platform == 'linux', 'Linux procfs and subreaper')
class SubreaperTest(unittest.TestCase):
    def test_private_helper_that_refuses_signal_is_still_reaped(self):
        def drain():
            # Isolate waitpid(-1) from the test runner's children. The private
            # helper exits on EOF, synchronized with the denied signal attempt.
            with subprocess.Popen([sys.executable, '-c', 'import sys; sys.stdin.buffer.read()'],
                                  stdin=subprocess.PIPE) as helper:
                def refuse(pid, sig):
                    self.assertEqual((pid, sig), (helper.pid, signal.SIGTERM))
                    helper.stdin.close()
                    raise PermissionError('signal denied')

                with patch.object(supervise.os, 'kill', side_effect=refuse):
                    supervise.finish_session()
                with self.assertRaises(ChildProcessError):
                    os.waitpid(helper.pid, os.WNOHANG)

        proc = multiprocessing.get_context('fork').Process(target=drain)
        proc.start()
        try:
            proc.join(timeout=5)
            self.assertEqual(proc.exitcode, 0, 'private helper was not reaped after a refused signal')
        finally:
            if proc.is_alive():
                proc.kill()
                proc.join()

    def test_double_fork_is_attributed_and_unrelated_sibling_is_not(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp, 'child')
            program = ('import os,sys,time,pathlib\n'
                       'if os.fork(): os._exit(0)\n'
                       'os.setsid()\n'
                       'pathlib.Path(sys.argv[1]).write_text(str(os.getpid()))\n'
                       'time.sleep(8)')
            read, write = os.pipe()
            guard = subprocess.Popen([sys.executable, TOOLS / 'supervise.py', str(write), sys.executable,
                                      '-c', program, marker], pass_fds=(write,))
            os.close(write)
            try:
                with os.fdopen(read) as stream:
                    receipt = json.load(stream)
                end = time.monotonic() + 4
                while time.monotonic() < end:
                    tree = accounting.inventory(guard.pid)
                    if marker.exists() and marker.read_text() and int(marker.read_text()) in tree:
                        adopted = int(marker.read_text())
                        if tree[adopted][0] == guard.pid:
                            break
                    time.sleep(.01)
                else:
                    self.fail('detached helper was not adopted by launch subreaper')
                self.assertNotIn(os.getpid(), tree)
                self.assertNotEqual(adopted, receipt['pid'])
                self.assertGreater(accounting.pss_bytes(Path(f'/proc/{adopted}/smaps_rollup').read_text()), 0)
            finally:
                for pid in accounting.inventory(guard.pid):
                    try:
                        os.kill(pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                guard.wait(timeout=10)

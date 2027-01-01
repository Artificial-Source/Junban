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
    def test_only_missing_listing_falls_back_to_direct_children(self):
        parent = os.getpid()
        table = {parent + 1: (parent, 1, 'helper'), parent + 2: (parent + 1, 2, 'nested'),
                 parent + 3: (os.getppid(), 3, 'sibling')}
        with patch.object(supervise, 'Path') as path, patch.object(accounting, 'process_table', return_value=table) as scan:
            listing = path.return_value.read_text
            listing.return_value = '5 6 '
            self.assertEqual(supervise.session_children(), {5, 6})
            listing.side_effect = PermissionError
            with self.assertRaises(PermissionError):
                supervise.session_children()
            scan.assert_not_called()
            listing.side_effect = FileNotFoundError
            self.assertEqual(supervise.session_children(), {parent + 1})
            scan.assert_called_once_with()

    def test_mismatched_procfs_pid_is_rejected(self):
        with patch.object(os, 'readlink', return_value=str(os.getpid() + 1)):
            with self.assertRaisesRegex(RuntimeError, 'PID namespace'):
                supervise.session_children()

    def test_procfs_pid_must_be_a_child_in_the_calling_namespace(self):
        # A different procfs mount can present a PID that also exists locally.
        # The current process is a real local PID, but never its own child.
        with patch.object(supervise, 'Path') as path, patch.object(os, 'waitpid', return_value=(0, 0)), \
                patch.object(os, 'kill', side_effect=AssertionError('attempted to signal a non-child')):
            path.return_value.read_text.return_value = str(os.getpid())
            with self.assertRaisesRegex(RuntimeError, 'not a child'):
                supervise.finish_session()

    def test_private_helper_that_refuses_signal_is_still_reaped(self):
        self._check_refusing_helper()

    def test_private_helper_reaped_without_proc_children_file(self):
        with patch.object(supervise, 'Path') as path:
            path.return_value.read_text.side_effect = FileNotFoundError
            self._check_refusing_helper()

    def _check_refusing_helper(self):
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

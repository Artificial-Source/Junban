"""Run with a non-root Linux login, systemd --user and a trusted HOME parent.

JUNBAN_TEST_BIN and JUNBAN_TEST_DIST select matching locally built inputs.
"""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[3]
BIN = Path(os.environ.get("JUNBAN_TEST_BIN", ROOT / "target/release"))
DIST = Path(os.environ.get("JUNBAN_TEST_DIST", ROOT / "dist"))


class HostedInstall(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(
            dir=os.environ.get("JUNBAN_TEST_PARENT", Path.home()), prefix="junban install ",
        )
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.env = {**os.environ, "HOME": str(self.home), "XDG_DATA_HOME": str(self.home / "profile data")}
        self.cli = self.home / ".local/bin/junban"
        self.web = self.cli.with_name("junban-web")

    def cmd(self, *args, check=True):
        return subprocess.run(args, env=self.env, text=True, capture_output=True, check=check, timeout=45)

    def install(self, **kwargs):
        return self.cmd(ROOT / "scripts/linux-install/install.sh", "--web", BIN, DIST, **kwargs)

    def stop(self):
        if self.web.exists():
            self.cmd(self.web, "stop")

    def test_restart_upgrade_and_reinstall_keep_one_discoverable_workspace(self):
        self.install()
        self.addCleanup(self.stop)
        self.cmd(self.web, "start", "--bind", "127.0.0.1:0")
        status = self.cmd(self.cli, "status").stdout
        self.assertIn("mode: discovered", status)
        address = next(line.removeprefix("address: ") for line in status.splitlines() if line.startswith("address: "))
        with urlopen(f"http://{address}/", timeout=3) as page:
            self.assertEqual(page.read(), (DIST / "index.html").read_bytes())
        self.assertIn(address, self.cmd(self.web, "status").stdout)
        self.cmd(self.cli, "task", "add", "Keep the same task")
        tasks = self.cmd(self.cli, "--json", "task", "list").stdout
        self.assertIn("Keep the same task", tasks)
        self.stop()
        self.assertIn("Stopped", self.cmd(self.web, "status").stdout)
        self.install()
        self.cmd(self.web, "start", "--bind", "127.0.0.1:0")
        self.assertEqual(json.loads(self.cmd(self.cli, "--json", "task", "list").stdout), json.loads(tasks))
        self.stop()
        self.cmd(ROOT / "scripts/linux-install/uninstall.sh", "--web")
        self.assertFalse(self.cli.is_symlink())
        self.assertFalse(self.web.is_symlink())
        self.install()
        self.assertEqual(json.loads(self.cmd(self.cli, "--json", "task", "list").stdout), json.loads(tasks))

    def test_install_refuses_an_unrelated_command(self):
        self.cli.parent.mkdir(parents=True)
        self.cli.write_text("my unrelated command")
        self.assertNotEqual(self.install(check=False).returncode, 0)
        self.assertEqual(self.cli.read_text(), "my unrelated command")
        self.assertFalse(self.web.is_symlink())

    def test_removal_preserves_unrelated_files_inside_installation(self):
        self.install()
        notes = self.web.resolve().parent / "dist/my-notes.txt"
        notes.write_text("my notes")
        self.assertNotEqual(self.cmd(ROOT / "scripts/linux-install/uninstall.sh", "--web", check=False).returncode, 0)
        self.assertEqual(notes.read_text(), "my notes")
        self.assertTrue(self.cli.is_file())

    def test_rejects_group_writable_ancestor_and_symlinked_plugin_host(self):
        self.home.chmod(0o770)
        self.assertNotEqual(self.install(check=False).returncode, 0)
        self.assertFalse(self.cli.exists())
        self.home.chmod(0o700)
        self.install()
        host = self.web.resolve().parent / "junban-plugin-host"
        host.unlink()
        host.symlink_to(BIN / host.name)
        self.assertNotEqual(self.cmd(self.web, "start", check=False).returncode, 0)
        self.assertIn("Stopped", self.cmd(self.web, "status").stdout)

    def test_managed_commands_do_not_adopt_an_independent_owner(self):
        self.install()
        profile = Path(self.env["XDG_DATA_HOME"]) / "junban"
        with subprocess.Popen(
            [BIN / "junban-server", "--bind", "127.0.0.1:0", "--web-dir", DIST],
            env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        ) as owner:
            try:
                deadline = time.monotonic() + 10
                while not (profile / "runtime.json").exists():
                    self.assertIsNone(owner.poll())
                    self.assertLess(time.monotonic(), deadline, "independent owner did not start")
                    time.sleep(0.05)
                self.assertNotEqual(self.cmd(self.web, "start", "--bind", "127.0.0.1:0", check=False).returncode, 0)
                self.assertIn("Stopped", self.cmd(self.web, "status").stdout)
                self.stop()
                self.assertIn("mode: discovered", self.cmd(self.cli, "status").stdout)
                self.assertIsNone(owner.poll())
            finally:
                owner.terminate()

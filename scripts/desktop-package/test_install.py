import unittest
from pathlib import Path

from install import windows_powershell


class WindowsPowerShellTest(unittest.TestCase):
    def test_preserves_system_root_and_removes_incompatible_module_path(self):
        for root_key in ("SYSTEMROOT", "SystemRoot"):
            with self.subTest(root_key=root_key):
                original = {root_key: "C:/Windows", "PsModulePath": "incompatible", "PATH": "unchanged"}
                args, env = windows_powershell(original)
                self.assertEqual(args[0], Path("C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"))
                self.assertEqual(env, {root_key: "C:/Windows", "PATH": "unchanged"})
                self.assertEqual(original["PsModulePath"], "incompatible")

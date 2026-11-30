import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

from install import windows_powershell
from native_ui import NativeUi


class WindowsPowerShellTest(unittest.TestCase):
    def test_preserves_system_root_and_removes_incompatible_module_path(self):
        for root_key in ("SYSTEMROOT", "SystemRoot"):
            with self.subTest(root_key=root_key):
                original = {root_key: "C:/Windows", "PsModulePath": "incompatible", "PATH": "unchanged"}
                args, env = windows_powershell(original)
                self.assertEqual(args[0], Path("C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"))
                self.assertEqual(env, {root_key: "C:/Windows", "PATH": "unchanged"})
                self.assertEqual(original["PsModulePath"], "incompatible")

    def test_uia_timeout_retains_only_stage_metadata_and_correlates_hwnd(self):
        def run(args, **kwargs):
            if args[0] == "powershell":
                return subprocess.CompletedProcess(args, 0, stdout="2147549183\r\n")
            kwargs["stderr"].write(b"unstructured output not suitable for diagnostics\n"
                                   b"uia-stage: 81ms selected hwnd=2147549183\n"
                                   b"uia-stage: 419ms searching first visible exact name\n")
            raise subprocess.TimeoutExpired(args, kwargs["timeout"])

        with (patch("native_ui.platform.system", return_value="Windows"),
              patch("native_ui.windows_powershell", return_value=(("system-powershell",), {})),
              patch("native_ui.subprocess.run", side_effect=run) as subprocess_run):
            ui = NativeUi(None)
            ui.witness_task_window(321, "synthetic fixture title")
            with self.assertRaises(RuntimeError) as exc:
                ui.observe(321, "Settings")
        detail = str(exc.exception)
        self.assertIn("task_witness_hwnd=2147549183 same_hwnd=True", detail)
        self.assertIn("419ms searching first visible exact name", detail)
        self.assertNotIn("unstructured", detail)
        self.assertNotIn("synthetic fixture title", detail)
        self.assertEqual(subprocess_run.call_args.kwargs["timeout"], 15)

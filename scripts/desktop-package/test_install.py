import os
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from install import windows_powershell
from native_ui import NativeUi
from smoke import weakened_sibling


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
            if args[4].name == "workspace-uia.ps1":
                return subprocess.CompletedProcess(args, 0, stdout="2147549183\r\n")
            kwargs["stderr"].write(b"unstructured output not suitable for diagnostics\n"
                                   b"uia-stage: 81ms selected hwnd=2147549183\n"
                                   b"uia-stage: 419ms searching first visible exact name\n")
            raise subprocess.TimeoutExpired(args, kwargs["timeout"])

        with (patch("native_ui.platform.system", return_value="Windows"),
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
        self.assertEqual({tuple(call.args[0][:4]) for call in subprocess_run.call_args_list},
                         {("powershell", "-NoProfile", "-NonInteractive", "-File")})

    def test_windows_about_invokes_only_ordinary_navigation_not_consent(self):
        with patch("native_ui.platform.system", return_value="Windows"):
            ui = NativeUi(None)
        with patch.object(ui, "query", return_value=True) as query:
            ui.about(321)
            ui.click(321, "Install and restart")
        self.assertEqual([(call.args[1], call.kwargs) for call in query.call_args_list], [
            ("Settings", {"invoke": True}),
            ("Close settings", {"prefix": False}),
            ("About", {"invoke": True}),
            ("Check for updates", {"prefix": False}),
            ("Install and restart", {"press": True, "prefix": False}),
        ])

    def test_click_failure_keeps_mouse_refusal_when_later_query_has_no_point(self):
        def run(args, **kwargs):
            kwargs["stderr"].write(b"uia-stage: 100ms searching exact name candidates\n")
            return next(attempts)

        attempts = iter([subprocess.CompletedProcess([], 0, b"point"),
                         subprocess.CompletedProcess([], 3, b"")])
        with (patch("native_ui.platform.system", return_value="Windows"),
              patch("native_ui.subprocess.run", side_effect=run),
              patch("native_ui.click_windows", return_value="foreground activation denied"),
              patch("smoke.time.monotonic", side_effect=[0, 0, 0, 0.1, 0.2, 0.2, 0.3, 1.1]),
              patch("smoke.time.sleep")):
            ui = NativeUi(None)
            with self.assertRaisesRegex(RuntimeError, "Win32 refused native mouse input: foreground activation denied"):
                ui.click(321, "Install and restart", seconds=1)

    def test_download_does_not_consent_when_artifact_was_requested_early(self):
        from update import start_download

        with patch("native_ui.platform.system", return_value="Windows"):
            ui = NativeUi(None)
        feed = type("PrematureFeed", (), {"hits": lambda _: ["/update", "/artifact"]})()
        with patch.object(ui, "query", return_value=True) as query:
            with self.assertRaisesRegex(RuntimeError, "updater request sequence"):
                start_download(ui, 321, "0.1.91", feed)
        self.assertEqual([(call.args[1], call.kwargs) for call in query.call_args_list], [
            ("Check for updates", {"invoke": True}),
            ("Junban 0.1.91 is available", {"prefix": False}),
            ("Junban ephemeral CI update", {"prefix": False}),
            ("Install update", {"press": True, "prefix": True}),
            ("Install and restart Junban?", {"prefix": False}),
        ])

    def test_weak_fixture_restores_the_original_file_even_on_failure(self):
        for fail_grant in (False, True):
            with self.subTest(fail_grant=fail_grant), TemporaryDirectory() as directory:
                host = Path(directory) / "junban-plugin-host.exe"
                host.write_bytes(b"installed executable")
                original = host.stat()

                def grant(args, **kwargs):
                    fixture = host.parent / args[1]
                    self.assertEqual(kwargs["cwd"], host.parent)
                    self.assertFalse(os.path.samestat(fixture.stat(), original))
                    if fail_grant:
                        raise ValueError("grant failed")

                with (patch.dict(os.environ, RUNNER_ENVIRONMENT="github-hosted"),
                      patch("smoke.os.name", "nt"),
                      patch("smoke.subprocess.run", side_effect=grant)):
                    with self.assertRaisesRegex(ValueError, "grant failed" if fail_grant else "probe failed"):
                        with weakened_sibling(host):
                            self.assertFalse(os.path.samestat(host.stat(), original))
                            self.assertEqual(host.read_bytes(), b"installed executable")
                            raise ValueError("probe failed")
                self.assertTrue(os.path.samestat(original, host.stat()))
                self.assertEqual(list(host.parent.iterdir()), [host])

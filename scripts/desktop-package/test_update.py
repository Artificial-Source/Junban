import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from update import RESTART_ACTION, ROOT


class UpdateGateTest(unittest.TestCase):
    def test_recovery_selects_the_restart_only_boot_action(self):
        # After owner shutdown the startup window can only launch a successor.
        # Check the exact accessible name used by both installed recovery trials.
        probe = """
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { JSDOM } = require("jsdom");
const { getByRole } = require("@testing-library/dom");
const boot = file => readFileSync("src-tauri/boot/" + file, "utf8");
const page = new JSDOM(boot("index.html"), { runScripts: "outside-only" }).window;
page.eval(boot("boot.js"));
for (const [restart, name] of [[false, "Retry"], [true, process.argv[1]]]) {
    page.showStartupError("Could not start", restart);
    const action = getByRole(page.document.body, "button", { name });
    assert.equal(action.disabled, false);
    assert.equal(page.document.activeElement, action);
}
"""
        subprocess.run(["node", "-e", probe, RESTART_ACTION], cwd=ROOT, check=True)

    def test_unavailable_native_ui_records_reason_and_fails_command(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            package = root / "package.json"
            package.write_text(json.dumps({"commit": "test-revision"}))
            output = root / "updater.json"
            # Replace the destructive installer trial, not its reporting or exit path.
            trial = """from unittest.mock import patch
import update
with patch.object(update, 'run_cases', side_effect=update.HostedUiUnavailable('no interactive desktop')):
    update.main()
"""
            command = [sys.executable, "-B", "-c", trial, "--target", "aarch64-pc-windows-msvc",
                       "--bundle-dir", root, "--production-evidence", package, "--output", output]
            result = subprocess.run(command, cwd=Path(__file__).parent, capture_output=True, timeout=10,
                                    env={**os.environ, "GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted",
                                         "RUNNER_TEMP": directory})
            self.assertEqual(json.loads(output.read_bytes()), {
                "commit": "test-revision", "target": "aarch64-pc-windows-msvc", "cases": {},
                "status": "not_observed_hosted_runner_limit", "limitation": "no interactive desktop",
            })
            self.assertNotEqual(result.returncode, 0, "an unobserved update must not pass the CI gate")

"""Compare real CLI/MCP discovery before and after enabling the installed signed timer."""

import argparse
import hashlib
import json
import os
import runpy
import signal
import subprocess
import sys
from pathlib import Path


parser = argparse.ArgumentParser(description=__doc__)
for arg in ("build", "sdk-python", "output"):
    parser.add_argument("--" + arg, type=Path, required=True)
args = parser.parse_args()
root = Path.cwd()
build = args.build.resolve(strict=True)
sha = (build / "revision").read_text().strip()
inputs = json.loads((build / "candidate-inputs.json").read_bytes())
assert (
    inputs["source"]
    == sha
    == subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
)
work = Path(os.environ["JUNBAN_QA_HOME"])
assert Path.home() == work and os.environ["XDG_CURRENT_DESKTOP"] == "OPENBOX"
assert not os.environ.get("WAYLAND_DISPLAY") and os.environ["GDK_BACKEND"] == "x11"
profile = Path(os.environ["XDG_DATA_HOME"]) / "junban"
prefix = Path((build / "install-prefix").read_text().strip())
desktop = prefix / "root/usr/bin/junban-desktop"
client = prefix / "clients/junban"
mcp = prefix / "clients/junban-mcp"
paths = dict(
    installedDesktop=desktop,
    installedPluginHost=desktop.with_name("junban-plugin-host"),
    installedCli=client,
    installedMcp=mcp,
)
identities = {}
for name, path in paths.items():
    with path.open("rb") as f:
        identities[name] = hashlib.file_digest(f, "sha256").hexdigest()
    assert identities[name] == inputs["sha256"][name], name

sys.path[:0] = [
    str(root / "tests/desktop/shared-workspace"),
    str(root / "scripts/desktop-package"),
    str(root / "scripts/desktop-qa"),
]
from smoke import Owner, activate, add_task
from mcp_session import cli, TITLE, NOTE
from run import quit_owner


def check_read_scope(owner):
    credential = work / "read-only.token"
    created = cli(
        client,
        profile,
        "auth",
        "create",
        "--name",
        "Catalog reader",
        "--scope",
        "read",
        "--write-token",
        credential,
    )
    assert created["scopes"] == ["read"]
    args = ["--server", owner.origin, "--credential-file", str(credential)]
    peer = protocol["start_mcp"](
        "", mcp, args, secrets_list=[], repo_root=root, measure_memory=False
    )
    try:
        peer.initialize()
        listed, _ = peer.request("tools/list", {})
        received = {row["name"] for row in listed["result"]["tools"]}
        expected = {
            row["name"] for row in cli(client, profile, "tools", "list", "--scope", "read")["tools"]
        }
        assert received == expected and "get_task" in received and "create_task" not in received
        peer.close_stdin()
        assert peer.wait() == 0
        return len(received)
    finally:
        if peer.proc.poll() is None:
            peer.kill(signal.SIGKILL)
            peer.wait(5)
        cli(client, profile, "auth", "revoke", created["id"], "--confirm", "revoke")


protocol = runpy.run_path(str(root / "scripts/check-phase5-automation-budget.py"))
report = {"source": sha, "binary_sha256": identities, "catalog": {}}
with Owner(desktop, profile, work) as owner:
    session = protocol["start_mcp"](
        "", mcp, ["--data-dir", str(profile)], secrets_list=[], repo_root=root, measure_memory=False
    )
    try:
        session.initialize()

        def rpc(method, params):
            reply, _ = session.request(method, params)
            assert "result" in reply, method
            return reply["result"]

        def catalogs():
            raw = subprocess.check_output(
                [client, "--data-dir", profile, "--json", "tools", "list"]
            )
            tools = rpc("tools/list", {})["tools"]
            names = {tool["name"] for tool in tools}
            assert "get_task" in names and not any("plugin" in n or "pomodoro" in n for n in names)
            encoded = json.dumps(tools, separators=(",", ":"), sort_keys=True).encode()
            return {
                "cli_tools_sha256": hashlib.sha256(raw).hexdigest(),
                "mcp_tools": len(tools),
                "mcp_tools_sha256": hashlib.sha256(encoded).hexdigest(),
            }

        before = catalogs()
        timer = activate(owner)
        assert timer["metric"] == "25:00"
        report["timer"] = {k: timer[k] for k in ("plugin", "package_sha256", "metric")}
        after = catalogs()
        assert before == after, "signed timer changed the automation catalog"
        report["catalog"].update(before_plugin=before, after_plugin=after)
        report["catalog"]["matching_cli_and_scoped_mcp_read_names"] = check_read_scope(owner)

        task = add_task(owner, TITLE, today=True)
        event = cli(client, profile, "task", "edit", task, "--description", NOTE)["event"]
        assert event["primary"]["id"] == task
        read = rpc("resources/read", {"uri": "junban://tasks/" + task})
        assert json.loads(read["contents"][0]["text"])["id"] == task
        resources = rpc("resources/list", {})["resources"]
        assert any(row["uri"] == "junban://today" for row in resources)
        prompts = {row["name"] for row in rpc("prompts/list", {})["prompts"]}
        expected = {"plan-my-day", "triage-inbox", "weekly-review"}
        assert expected <= prompts
        for name in sorted(expected):
            assert rpc("prompts/get", {"name": name, "arguments": {}})["messages"]
        report["local_discovery"] = {
            "prompts_exercised": sorted(expected),
            "resources_seen": len(resources),
            "matched_task_resource": True,
        }

        options = dict(
            cli=str(client),
            mcp=str(mcp),
            task_id=task,
            origin=owner.origin,
            revision=event["revision"],
            profile=str(profile),
        )
        peer = subprocess.run(
            [args.sdk_python, "-B", root / "tests/desktop/shared-workspace/mcp_session.py"],
            cwd=work,
            input=json.dumps(options),
            capture_output=True,
            text=True,
            timeout=60,
        )
        if peer.returncode:
            raise RuntimeError(
                "Official scoped MCP client failed; its private transcript is not public evidence"
            )
        report["credential"] = json.loads(peer.stdout)
        assert report["credential"]["denial"] == "authentication_required"
        session.close_stdin()
        assert session.wait() == 0
        report["local_discovery"]["eof_exit"] = 0
    finally:
        if session.proc.poll() is None:
            session.kill(signal.SIGKILL)
            session.wait(5)
    quit_result = quit_owner(owner)
    assert quit_result["released_lock_and_listener"] and quit_result["exit"] == 0
    report["owner_quit"] = {"released_lock_and_listener": True, "exit": quit_result["exit"]}

args.output.write_text(json.dumps(report, indent=2) + "\n")

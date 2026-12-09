"""Scoped official SDK peer for the installed shared-workspace check."""
import asyncio
import json
import os
import subprocess
import sys
from importlib.metadata import version
from pathlib import Path


TITLE = "Bind the atlas"
NOTE = "Use the linen cover"
FINAL_TITLE = "Deliver the bound atlas"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def cli(binary, profile, *args):
    env = os.environ.copy()
    env.pop("JUNBAN_CREDENTIAL_FILE", None)
    result = subprocess.run([binary, "--data-dir", profile, "--json", *args], cwd=Path(profile).parent,
                            env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
    require(result.stdout.endswith(b"\n") and b"jba_" not in result.stdout,
            "CLI stdout was not a newline-terminated, credential-free document")
    value = json.loads(result.stdout)  # Reject extra values and non-JSON diagnostics.
    if result.returncode:
        raise RuntimeError(f"CLI {args[0]} failed: {value['error']['code']}")
    return value


async def run(options):
    # This interpreter is the same external QA SDK used by the catalog trial;
    # the desktop process and its CLI/MCP peers never import Python or Node.
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client
    from mcp_types import jsonrpc_message_adapter

    task_id, revision = options["task_id"], options["revision"]
    credential = Path.cwd() / "assistant.token"
    created = cli(options["cli"], options["profile"], "auth", "create", "--name", "Bookbinder",
                  "--scope", "read", "--scope", "write", "--write-token", credential)
    require(set(created["scopes"]) == {"read", "write"}, "unexpected assistant scopes")

    # Keep the SDK's real stdio transport. tee lets us check even trailing stdout
    # that the SDK drains during shutdown, and the exit receipt distinguishes EOF
    # from the SDK killing a transport that didn't finish. Both files stay private.
    capture = 'set -o pipefail; "$@" | tee frames; rc=$?; echo "$rc" > mcp-exit; exit "$rc"'
    # Writes are the owner's opt-in on the MCP host, on top of the credential's scope.
    server = StdioServerParameters(command="/bin/bash", args=["-c", capture, "mcp-stdio",
        options["mcp"], "--server", options["origin"], "--credential-file", str(credential),
        "--allow-writes"])
    uri = f"junban://tasks/{task_id}"
    async with stdio_client(server, errlog=sys.stderr) as streams:
        async with ClientSession(*streams, read_timeout_seconds=10) as session:
            await session.discover()
            read = await session.read_resource(uri)
            task = json.loads(read.contents[0].text)
            require((task["id"], task["title"], task["description"], task["revision"]) ==
                    (task_id, TITLE, NOTE, revision), "MCP did not read the CLI edit on the original task")
            edit = await session.call_tool("patch_task", {"task_id": task_id, "title": FINAL_TITLE})
            require(not edit.is_error, "MCP edit failed")
            event = edit.structured_content["event"]
            require(event["primary"]["id"] == task_id and event["revision"] == revision + 1,
                    "MCP edit returned the wrong task or revision")

            revoked = cli(options["cli"], options["profile"], "auth", "revoke", created["id"], "--confirm", "revoke")
            require(revoked["revoked"] == created["id"], "CLI revoked the wrong credential")
            denied = await session.call_tool("patch_task", {"task_id": task_id, "title": "Unapproved alteration"})
            require(denied.is_error and denied.structured_content is None, "revoked MCP write was not denied")
            code = json.loads(denied.content[0].text)["error"]["code"]
            require(code == "authentication_required", "revoked MCP write failed for a non-auth reason")

    require(Path("mcp-exit").read_text().strip() == "0", "installed MCP did not exit cleanly on EOF")
    count = 0
    with Path("frames").open("rb") as frames:
        for line in frames:
            require(line.endswith(b"\n") and b"jba_" not in line, "invalid or credential-bearing MCP stdout")
            try:
                jsonrpc_message_adapter.validate_json(line, by_name=False)
            except ValueError:
                raise RuntimeError("non-protocol output on MCP stdout") from None
            count += 1
    require(count > 0, "no MCP stdout observed")
    return {"sdk": version("mcp"), "stdout_frames": count, "denial": code, "revision": event["revision"]}


if __name__ == "__main__":
    print(json.dumps(asyncio.run(run(json.load(sys.stdin)))))

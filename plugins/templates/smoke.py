"""Operator HTTP helpers for a freshly created, disposable loopback profile only."""

import base64
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4

PLUGINS = "/api/v1/plugins"
FENCE_FIELDS = ("package_generation", "activation_epoch", "host_session_id")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@contextmanager
def disposable_server(bin_dir):
    """Yield a JSON request function; stop the server and remove its test profile on exit."""
    bin_dir = Path(bin_dir).resolve()
    server = bin_dir / "junban-server"
    if not server.is_file() or not (bin_dir / "junban-plugin-host").is_file():
        raise RuntimeError("Use a directory with matching junban-server and junban-plugin-host binaries.")
    with tempfile.TemporaryDirectory(prefix="junban-plugin-test-") as directory:
        profile = Path(directory) / "profile"
        web = Path(directory) / "empty-web"
        web.mkdir()
        with subprocess.Popen(
            [server, "--bind", "127.0.0.1:0", "--data-dir", profile, "--web-dir", web],
            cwd=directory, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
        ) as process:
            try:
                metadata = profile / "runtime.json"
                opener = build_opener(ProxyHandler({}), NoRedirect())
                deadline = time.monotonic() + 20
                while time.monotonic() < deadline:
                    if process.poll() is not None:
                        raise RuntimeError(f"Disposable Junban server exited: {process.returncode}")
                    if metadata.is_file():
                        runtime = json.loads(metadata.read_text())
                        address = runtime["address"]
                        if runtime["pid"] != process.pid or not re.fullmatch(r"127\.0\.0\.1:[1-9][0-9]{0,4}", address):
                            raise RuntimeError("Unexpected disposable server identity or address.")
                        base = f"http://{address}"
                        try:
                            with opener.open(base + "/api/v1/health", timeout=1) as response:
                                if json.load(response)["instance_id"] != runtime["instance_id"]:
                                    raise RuntimeError("Unexpected disposable server health identity.")
                        except URLError:
                            pass
                        else:
                            break
                    time.sleep(0.1)
                else:
                    raise RuntimeError("Disposable Junban server did not become ready.")

                token = (profile / "access-token").read_text().strip()

                def request(method, path, body=None):
                    if not path.startswith("/api/v1/"):
                        raise ValueError("Use a Junban API path on the disposable server.")
                    headers = {"Authorization": "Bearer " + token}
                    if method in {"POST", "PUT", "DELETE", "PATCH"}:
                        headers["Idempotency-Key"] = str(uuid4())
                    if isinstance(body, bytes):
                        headers["Content-Type"] = "application/octet-stream"
                    elif body is not None:
                        body = json.dumps(body).encode()
                        headers["Content-Type"] = "application/json"
                    req = Request(base + path, data=body, headers=headers, method=method)
                    try:
                        with opener.open(req, timeout=90) as response:
                            return json.load(response)
                    except HTTPError as error:
                        with error:
                            payload = json.load(error)
                        detail = payload.get("error", {})
                        raise RuntimeError(
                            f"{method} {path.split('?')[0]}: HTTP {error.code} "
                            f"{detail.get('code', '')} (request {payload.get('request_id', 'unknown')})"
                        ) from None

                yield request
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        process.kill()


@contextmanager
def smoke_plugin(bin_dir, package, public_key, plugin_id, expected_permissions):
    """Run an automated install test; always starts its own empty loopback profile."""
    package = Path(package).read_bytes()
    key = Path(public_key).read_bytes()
    if len(key) != 32:
        raise ValueError("Supply the separate raw 32-byte publisher public key.")
    public_key_base64 = base64.b64encode(key).decode("ascii")
    with disposable_server(bin_dir) as request:
        preview = request("POST", f"{PLUGINS}/packages/inspect", package)
        if (preview["plugin_id"] != plugin_id or
            preview["package_sha256"] != hashlib.sha256(package).hexdigest() or
            preview["publisher_key_id"] != hashlib.sha256(key).hexdigest() or
            preview["publisher_public_key_base64"] != public_key_base64 or
            preview["permissions"] != expected_permissions or preview["dependencies"]):
            raise RuntimeError("Unexpected plugin ID, digest, signer, permissions or dependencies in preview.")
        print(json.dumps(preview, indent=2), flush=True)

        key_id = preview["publisher_key_id"]
        request("PUT", f"{PLUGINS}/community-policy", {"enabled": True})
        request("PUT", f"{PLUGINS}/publishers/{key_id}", {"public_key_base64": public_key_base64})
        confirmations = {f"expected_{name}": preview[name] for name in (
            "plugin_id", "version", "package_sha256", "publisher_key_id", "permission_hash",
        )}
        confirmations["expected_compatibility"] = preview["junban_compatibility"]
        request("POST", f"{PLUGINS}/packages/install?{urlencode(confirmations)}", package)
        path = f"{PLUGINS}/{plugin_id}"
        installed = request("GET", path)
        if installed["desired_enabled"] or installed["granted_permissions"]:
            raise RuntimeError("Expected a newly installed, disabled plugin without grants.")
        request("PUT", f"{path}/grants", {
            "package_generation": installed["package_generation"], "permissions": expected_permissions,
        })
        request("POST", f"{path}/enable")
        active = request("GET", path)
        if not active["desired_enabled"] or active["runtime_state"] != "active":
            raise RuntimeError(f"Plugin did not activate: {active['runtime_state']}")
        yield request


def contribution_fence(request, plugin_id, local_id, kind):
    for entry in request("GET", f"{PLUGINS}/contributions")["contributions"]:
        if (entry["plugin_id"], entry["local_id"], entry["kind"]) == (plugin_id, local_id, kind):
            return {key: entry[key] for key in FENCE_FIELDS}
    raise RuntimeError(f"No live {kind} contribution {plugin_id}/{local_id}.")


def render(request, plugin_id, surface_id, kind):
    fence = contribution_fence(request, plugin_id, surface_id, kind)
    path = f"{PLUGINS}/{plugin_id}/surfaces/{surface_id}/render"
    return request("POST", path, fence)["surface"]


def invoke_command(request, plugin_id, command_id, values=()):
    fence = contribution_fence(request, plugin_id, command_id, "command")
    path = f"{PLUGINS}/{plugin_id}/commands/{command_id}"
    outcome = request("POST", path, {**fence, "values": list(values)})
    if outcome["status"] != "completed":
        raise RuntimeError(f"Command did not complete: {outcome['status']}, {outcome.get('rejection')}")
    return outcome

"""Exercise a native installed owner and its real signed Pomodoro guest."""
from __future__ import annotations

import argparse
import base64
import contextlib
import datetime
import hashlib
import json
import os
import platform
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from install import ROOT, artifact_in, installed_acl, powershell
from scan import BLOCKED, NODE, hash_file

PLUGIN = "pomodoro"
PACKAGE_HASH = "829723f49e2ec911f93d40dfcc2664ee08f495f9e710d227434f07456e0d103b"
PUBLISHER = "35ab9815a29650c2985186daa06eef9362ff0312b89df0b080517ddcf18b8595"
PLUGIN_API = f"/api/v1/plugins/{PLUGIN}"
QA = ROOT / "scripts/desktop-qa"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def wait_for(label, condition, seconds=45, *, failure_detail=None):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if result := condition():
            return result
        time.sleep(0.2)
    detail = failure_detail() if failure_detail else None
    raise RuntimeError(f"timed out waiting for {label}" + (f": {detail}" if detail else ""))


def process_table():
    if os.name == "nt":
        values = json.loads(powershell(
            "@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath) | ConvertTo-Json -Compress"
        ))
        return {p["ProcessId"]: {"pid": p["ProcessId"], "ppid": p["ParentProcessId"],
                                 "name": p["Name"], "path": p["ExecutablePath"]} for p in values}
    values = subprocess.check_output(["ps", "-axo", "pid=,ppid=,state=,comm="], text=True)
    processes = {}
    for line in values.splitlines():
        pid, ppid, state, name = line.strip().split(maxsplit=3)
        if state.startswith("Z"):
            continue
        path = name if name.startswith("/") else None
        if platform.system() == "Linux":
            try:
                path = os.readlink(f"/proc/{pid}/exe")
            except OSError:
                pass
        processes[int(pid)] = {"pid": int(pid), "ppid": int(ppid), "name": Path(path or name).name, "path": path}
    return processes


def process_tree(pid, table):
    children = {pid}
    while True:
        previous = len(children)
        children.update(p["pid"] for p in table.values() if p["ppid"] in children)
        if len(children) == previous:
            return [table[p] for p in sorted(children) if p in table]


def default_profile(root):
    if os.name == "nt":
        # Never relocate LOCALAPPDATA: NSIS installs under its real value, and
        # a fabricated parent would conceal overlap of the web and data roots.
        return Path(os.environ["LOCALAPPDATA"]) / "ArtificialSource" / "Junban"
    if platform.system() == "Darwin":
        return root / "Library/Application Support/Junban"
    return root / "junban"


def default_path():
    if os.name == "nt":
        windows = Path(os.environ["SystemRoot"])
        return os.pathsep.join(str(p) for p in (windows / "System32", windows, windows / "System32/Wbem"))
    return "/usr/bin:/bin:/usr/sbin:/sbin"


class Owner:
    def __init__(self, binary: Path, profile: Path, cwd: Path, *, launch_args=(), path=None):
        if not (binary.is_absolute() and profile.is_absolute() and cwd.is_absolute()):
            raise ValueError("installed binary, profile and launch directory must be absolute")
        if cwd.is_relative_to(ROOT) or binary.is_relative_to(ROOT):
            raise ValueError("cannot launch or run from the checkout")
        self.binary, self.profile, self.cwd = binary, profile, cwd
        self.host = binary.with_name("junban-plugin-host" + binary.suffix)
        self.launch_args = launch_args
        self.environment = {**os.environ, "PATH": path if path is not None else default_path()}
        for key in ("LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "NODE_PATH", "JUNBAN_DATA_DIR",
                    "JUNBAN_PLUGIN_HOST", "JUNBAN_WEB_ROOT", "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"):
            self.environment.pop(key, None)
        if platform.system() == "Darwin":
            self.environment["HOME"] = str(profile.parents[2])
        elif os.name != "nt":
            self.environment["XDG_DATA_HOME"] = str(profile.parent)
        self.process = None

    @property
    def pid(self):
        return self.process.pid

    def __enter__(self):
        self.cwd.mkdir(parents=True, exist_ok=True)
        self.process = self.launch(*self.launch_args)
        try:
            self.attach(self.pid)
        except BaseException:
            self.stop()
            raise
        return self

    def launch(self, *args):
        return subprocess.Popen([self.binary, *args], cwd=self.cwd, env=self.environment,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def attach(self, expected_pid=None, *, not_pid=None):
        def ready():
            if expected_pid is not None and self.process and self.process.poll() is not None:
                raise RuntimeError(f"installed owner {expected_pid} exited before readiness ({self.process.returncode})")
            try:
                record = json.loads((self.profile / "runtime.json").read_bytes())
                pid = record["pid"]
                if pid == not_pid or (expected_pid is not None and expected_pid != pid) or record["version"] != 2:
                    return False
                address = record["address"]
                if not address.startswith("127.0.0.1:") or not address.split(":")[1].isdigit():
                    raise RuntimeError("installed owner published a non-loopback address")
                self.origin = f"http://{address}"
                self.instance = record["instance_id"]
                self._token = (self.profile / "access-token").read_text(encoding="utf-8").strip()
                if len(self._token) < 64 or any(char.isspace() for char in self._token):
                    raise RuntimeError("installed owner did not publish its synthetic profile credential")
                self.request("GET", "/api/v1/health", authenticated=False)
                self.request("GET", "/api/v1/sync-state")
                return pid
            except (OSError, json.JSONDecodeError):
                return False
        return wait_for("installed profile and authenticated product API", ready)

    def request(self, method, path, body=None, status=200, *, authenticated=True, operation_id=None):
        if not path.startswith("/api/v1/"):
            raise ValueError("use the installed public API")
        headers = {"Accept": "application/json"}
        if authenticated:
            headers["Authorization"] = "Bearer " + self._token
        if method != "GET":
            headers.update({"Origin": self.origin, "Idempotency-Key": operation_id or str(uuid.uuid4())})
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        outgoing = urllib.request.Request(self.origin + path, data=data, headers=headers, method=method)
        try:
            response = HTTP.open(outgoing, timeout=10)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            content = response.read(2 * 1024**2 + 1)
            if len(content) > 2 * 1024**2:
                raise RuntimeError(f"oversized response: {method} {path}")
            result = json.loads(content) if "json" in response.headers.get("Content-Type", "") else content
        expected = status if isinstance(status, tuple) else (status,)
        if response.status not in expected:
            code = result.get("error", {}).get("code") if isinstance(result, dict) else None
            raise RuntimeError(f"{method} {path}: HTTP {response.status} ({code}), expected {status}")
        return result

    def stop(self):
        if self.process is not None and self.process.poll() is None:
            self.process.kill()
            self.process.wait(timeout=10)

    def __exit__(self, *_):
        self.stop()


def fixed_host_path(entry, host):
    return entry["path"] and os.path.normcase(entry["path"]) == os.path.normcase(str(host))


def capture_tree(pid, host, count):
    def acceptable():
        table = process_table()
        tree = process_tree(pid, table)
        for entry in tree:
            if NODE.search(entry["name"]) or BLOCKED.search(entry["name"]):
                raise RuntimeError(f"unexpected runnable component {entry['name']}")
        all_hosts = [p for p in table.values() if fixed_host_path(p, host)]
        host_pids = {item["pid"] for item in all_hosts}
        known = {item["pid"] for item in tree}
        if len(host_pids) == count and host_pids <= known and any(item["pid"] == pid for item in tree):
            return {"owner_pid": pid, "tree": tree, "sibling_pids": sorted(host_pids)}
        return None
    return wait_for(f"process tree with exactly {count} installed sibling host(s)", acceptable)


def activate(owner):
    key = (ROOT / "plugins/registry/publisher-public-key.bin").read_bytes()
    if hashlib.sha256(key).hexdigest() != PUBLISHER:
        raise RuntimeError("fixture publisher fingerprint changed")
    owner.request("PUT", f"/api/v1/plugins/publishers/{PUBLISHER}",
                  {"public_key_base64": base64.b64encode(key).decode("ascii")})
    owner.request("POST", f"/api/v1/plugins/registry/{PLUGIN}/install",
                  {"version": "0.1.0", "expected_package_sha256": PACKAGE_HASH, "replace_existing": False})
    plugin = owner.request("GET", PLUGIN_API)
    if plugin["package_sha256"] != PACKAGE_HASH or not plugin["requested_permissions"]:
        raise RuntimeError("installed plugin did not match the retained signed fixture")
    owner.request("PUT", f"{PLUGIN_API}/grants", {"package_generation": plugin["package_generation"],
                                                 "permissions": plugin["requested_permissions"]})
    owner.request("POST", f"{PLUGIN_API}/enable")
    return handshake(owner)


def handshake(owner):
    def invoke(method, path, body=None):
        # The real renderer and startup reads share the admitted runtime.
        # Only an explicitly refused busy call is safe to repeat.
        reply = owner.request(method, path, body, status=(200, 429))
        code = reply.get("error", {}).get("code")
        if code == "plugin_busy":
            return None
        if code:
            raise RuntimeError(f"{method} {path}: unexpected response ({code})")
        return reply

    def surface():
        plugin = owner.request("GET", PLUGIN_API)
        if plugin.get("desired_enabled") is not True or plugin.get("runtime_state") != "active":
            return None
        current = invoke("GET", "/api/v1/plugins/contributions")
        if current is None:
            return None
        return next((item for item in current["contributions"]
                     if (item["plugin_id"], item["local_id"]) == (PLUGIN, "timer")), None)
    contribution = wait_for("real activated Pomodoro contribution", surface)
    fence = {key: contribution[key] for key in ("package_generation", "activation_epoch", "host_session_id")}
    uuid.UUID(fence["host_session_id"])
    wait_for("fenced Pomodoro reset", lambda: invoke("POST", f"{PLUGIN_API}/commands/reset", {**fence, "values": []}))
    reply = wait_for("fenced Pomodoro render", lambda: invoke("POST", f"{PLUGIN_API}/surfaces/timer/render", fence))
    timer = next(node for node in reply["surface"]["nodes"] if node["id"] == "timer-value")
    if timer["content"]["val"]["value"] != "25:00":
        raise RuntimeError("real signed Pomodoro plugin did not return the expected fenced metric")
    return {"plugin": PLUGIN, "package_sha256": PACKAGE_HASH, "metric": "25:00", **fence}


def add_task(owner, title, *, today=False):
    body = {"title": title}
    if today:
        body["due_date"] = datetime.date.today().isoformat()
    return owner.request("POST", "/api/v1/tasks", body, 201)["event"]["primary"]["id"]


def task_preserved(owner, task, title):
    value = owner.request("GET", f"/api/v1/tasks/{task}")
    if value["title"] != title:
        raise RuntimeError("installed owner did not preserve the task")


def evidence(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def linux_shared_workspace(owner, hosted_title):
    sys.path.insert(0, str(QA))
    import access

    access.observe("Complete task: " + hosted_title)
    revision = owner.request("GET", "/api/v1/sync-state")["revision"]
    title = "Task entered in the installed native desktop"
    access.task(title)
    page = owner.request("GET", "/api/v1/tasks")
    matches = [task for task in page["tasks"] if task["title"] == title]
    if len(matches) != 1 or page["revision"] <= revision:
        raise RuntimeError("native input did not commit exactly one task to the hosted API's owner")
    return {"hosted_operator_http_task_visible_in_webkit": True, "native_input_read_back_by_operator_http": True,
            "revision_before_native_input": revision, "revision_after_native_input": page["revision"]}


@contextlib.contextmanager
def hosted_browser(owner, **options):
    args = {"origin": owner.origin, "token": owner._token, **options}
    env = {name: value for name, value in os.environ.items() if name not in ("DEBUG", "PWDEBUG")}
    with subprocess.Popen(["node", ROOT / "scripts/desktop-package/hosted-browser.mjs"], cwd=owner.cwd,
                          env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as browser:
        try:
            browser.stdin.write(json.dumps(args) + "\n")
            browser.stdin.close()
            yield browser
        finally:
            if browser.poll() is None:
                browser.kill()
                browser.wait(timeout=10)


def run_hosted_browser(owner):
    sys.path.insert(0, str(QA))
    import access

    hosted_title = "Task entered in the hosted Chromium workspace"
    native_title = "Task entered in the native GTK workspace"
    with hosted_browser(owner, hostedTitle=hosted_title, nativeTitle=native_title) as browser:
        if browser.stdout.readline().strip() != "hosted-write-committed":
            raise RuntimeError("real hosted browser did not commit its task")
        access.observe("Complete task: " + hosted_title)
        previous = owner.request("GET", "/api/v1/sync-state")["revision"]
        access.task(native_title)
        if browser.stdout.readline().strip() != "native-write-visible-in-hosted-browser" or browser.wait(timeout=10) != 0:
            raise RuntimeError("real hosted browser did not read the native workspace write")
        after = owner.request("GET", "/api/v1/tasks")
        if after["revision"] <= previous or any(sum(t["title"] == title for t in after["tasks"]) != 1
                                                 for title in (hosted_title, native_title)):
            raise RuntimeError("browser and desktop did not mutate one shared committed stream")
        return {"hosted_chromium_to_webkit": True, "native_x11_to_hosted_chromium": True,
                "revision_before_native_input": previous, "revision_after_native_input": after["revision"]}


def witness(owner, artifact, revision, title, output):
    result = subprocess.run([sys.executable, "-B", QA / "native-observe.py", "--pid", str(owner.pid),
                             "--artifact", artifact, "--binary", owner.binary, "--revision", revision,
                             "--output", output, "--task-title", title], timeout=100)
    if result.returncode not in (0, 3):
        result.check_returncode()
    return json.loads(output.read_bytes())


@contextlib.contextmanager
def weakened_sibling(host):
    if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        raise RuntimeError("changing a package ACL requires a disposable hosted runner")
    if os.name == "nt":
        original = host.stat()
        digest = hash_file(host)
        stem = host.with_name(f".{host.name}.{uuid.uuid4().hex}")
        preserved = stem.with_suffix(".original")
        fixture = stem.with_suffix(".fixture")
        # Editing and restoring the DACL can normalize inherited ACEs.
        # Keep a link to the original NTFS object and weaken a byte-identical copy.
        os.link(host, preserved)
        replaced = False
        try:
            shutil.copyfile(host, fixture)
            if hash_file(fixture) != digest:
                raise RuntimeError("the weak placement fixture differs from the installed host executable")
            subprocess.run(["icacls.exe", fixture.name, "/grant", "*S-1-5-11:(W)"],
                           cwd=host.parent, check=True, timeout=15)
            os.replace(fixture, host)
            replaced = True
            yield
        finally:
            if replaced:
                os.replace(preserved, host)
                if not os.path.samestat(original, host.stat()):
                    raise RuntimeError("the original installed host file was not restored")
                if hash_file(host) != digest:
                    raise RuntimeError("the restored installed host executable changed")
            else:
                preserved.unlink()
                fixture.unlink(missing_ok=True)
    else:
        original = stat.S_IMODE(host.stat().st_mode)
        host.chmod(original | stat.S_IWOTH)
        try:
            yield
        finally:
            host.chmod(original)


def test_sibling_denial(binary, profile, cwd, temp):
    from native_ui import HostedUiUnavailable, NativeUi

    host = binary.with_name("junban-plugin-host" + binary.suffix)
    original = installed_acl((host,))
    with weakened_sibling(host):
        weak_acl = installed_acl((host,))[str(host)]
        with Owner(binary, profile, cwd) as owner:
            error = owner.request("GET", PLUGIN_API, status=503)["error"]["code"]
            if error != "plugin_installation_untrusted":
                raise RuntimeError(f"unexpected rejected placement error: {error}")
            title = "Task persisted under weakened package placement"
            task = add_task(owner, title, today=True)
            exported = owner.request("GET", "/api/v1/exports/tasks?format=json")
            if isinstance(exported, bytes):
                exported = json.loads(exported)
            if sum(t["title"] == title for t in exported["tasks"]) != 1:
                raise RuntimeError("weakened installation prevented export of the committed task")
            tree = capture_tree(owner.pid, host, 0)
            try:
                ui = NativeUi(temp)
                ui.witness_task_window(owner.pid, title)
                warning = "Plugins cannot run from this installation."
                ui.observe(owner.pid, warning, prefix=True)
                ui.navigate(owner.pid, "Settings")
                if os.name == "nt":
                    ui.observe(owner.pid, "Close settings")
                ui.navigate(owner.pid, "Extensions")
                if os.name == "nt":
                    ui.observe(owner.pid, "Retry extensions")
                ui.observe(owner.pid, warning, prefix=True)
                native = {"classification": "real", "observation": "warning visible before and after opening Extensions"}
            except HostedUiUnavailable as unavailable:
                native = {"classification": "absent", "reason": str(unavailable)}
    restored = installed_acl((host,))
    if restored != original:
        changes = {path: {"before": original.get(path), "after": restored.get(path)}
                   for path in original.keys() | restored.keys() if original.get(path) != restored.get(path)}
        raise RuntimeError(f"baseline install ACL was not restored: {json.dumps(changes, sort_keys=True)}")
    with Owner(binary, profile, cwd) as owner:
        task_preserved(owner, task, title)
        repaired = handshake(owner)
    return {"weakened_host_acl": weak_acl, "denial": error, "process": tree, "native_warning": native,
            "task_created_and_exported_via_http": True, "reactivated_without_grants_or_enable": repaired}


def exercise(binary, expected_hash, output, temp, *, artifact=None, revision=None):
    checks = {"status": "failed", "artifact_binary_sha256": expected_hash, "cwd_outside_checkout": True,
              "http_not_native_input": True, "commit": revision}
    if artifact:
        checks["installer_sha256"] = hash_file(artifact)
    try:
        profile = default_profile(temp / "profile")
        if os.name == "nt":
            if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or profile.exists():
                raise RuntimeError("Windows package smoke needs a fresh disposable hosted-runner profile")
            if profile.is_relative_to(binary.parent) or binary.parent.is_relative_to(profile):
                raise RuntimeError("default Windows profile overlaps the installed application")
            checks["real_default_profile_outside_install"] = str(profile)
        try:
            run_smoke(binary, expected_hash, temp, checks, artifact, revision, output, profile)
        finally:
            if os.name == "nt" and profile.exists():
                # Disposable hosted runner; this path did not exist on entry.
                # TEMP may be on another volume, so don't rename across drives.
                shutil.rmtree(profile)
        checks["status"] = "passed"
    finally:
        evidence(output, checks)
        print(json.dumps(checks, indent=2))


def run_smoke(binary, expected_hash, temp, checks, artifact, revision, output, profile):
    launch_dir = temp / "outside-checkout"
    if hash_file(binary) != expected_hash:
        raise RuntimeError("native smoke was not run on the scanned artifact")
    with Owner(binary, profile, launch_dir) as owner:
        checks["clean"] = capture_tree(owner.pid, owner.host, 0)
        title = "Installed desktop package smoke"
        task = add_task(owner, title, today=True)
        if artifact and platform.system() in ("Darwin", "Windows"):
            checks["native_workspace"] = witness(owner, artifact, revision, title,
                                                  output.with_name("native-workspace.json"))
        if platform.system() == "Linux" and os.environ.get("JUNBAN_QA_HOME"):
            checks["shared_workspace"] = linux_shared_workspace(owner, title)
            if os.environ.get("GITHUB_ACTIONS") == "true":
                checks["hosted_browser_workspace"] = run_hosted_browser(owner)
            checks["clean"] = capture_tree(owner.pid, owner.host, 0)
        checks["activation"] = activate(owner)
        checks["active"] = capture_tree(owner.pid, owner.host, 1)
        old_instance = owner.instance
        pid = checks["active"]["sibling_pids"][0]
        owner.stop()
        wait_for("orphaned sibling to exit after native parent death", lambda: pid not in process_table())
        checks["active_parent_death"] = {"sibling_gone": True}
    with Owner(binary, profile, launch_dir) as owner:
        if owner.instance == old_instance:
            raise RuntimeError("profile was not reacquired by a new installed owner")
        task_preserved(owner, task, title)
        checks["after_parent_death"] = {"data_preserved": True, "activation": handshake(owner),
                                        "process": capture_tree(owner.pid, owner.host, 1)}
        if os.environ.get("GITHUB_ACTIONS") == "true" and artifact:
            from native_ui import HostedUiUnavailable, NativeUi
            try:
                ui = NativeUi(temp)
                ui.witness_task_window(owner.pid, title)
                ui.about(owner.pid, configured=False)
                checks["production_updates"] = {"classification": "real", "configured": False}
            except HostedUiUnavailable as unavailable:
                checks["production_updates"] = {"classification": "absent", "reason": str(unavailable)}
    if artifact and platform.system() in ("Darwin", "Windows"):
        checks["weak_installation"] = test_sibling_denial(binary, profile, launch_dir, temp)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install-evidence", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--bundle-dir", required=True, type=Path)
    args = parser.parse_args()
    info = json.loads(args.install_evidence.read_bytes())
    binary = Path(info["installed"]["main"])
    artifact = artifact_in(args.bundle_dir, info["package"]["format"]).resolve(strict=True)
    if hash_file(artifact) != info["package"]["sha256"]:
        raise RuntimeError("the selected installer did not match installation evidence")
    with tempfile.TemporaryDirectory(prefix="junban-package-smoke-") as temp:
        exercise(binary, info["binary_info"][binary.name]["sha256"], args.output, Path(temp).resolve(),
                 artifact=artifact, revision=info["commit"])


if __name__ == "__main__":
    main()

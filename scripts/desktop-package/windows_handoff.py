"""Collect only version, process and desktop identities after a failed NSIS handoff."""
import ctypes as c
import json
import subprocess

from install import windows_powershell
from scan import hash_file


def observe(owner, result):
    files = {}
    for path in (owner.binary, owner.host):
        try:
            digest = hash_file(path)
            files[path.name] = "/".join(version for version, key in (("A", "installed_a"), ("B", "expected_b"))
                                        if result[key][path.name]["sha256"] == digest) or "other"
        except FileNotFoundError:
            files[path.name] = "missing"
        except OSError:
            files[path.name] = "unreadable"
    runtime = owner.profile / "runtime.json"
    try:
        pid = json.loads(runtime.read_bytes())["pid"]
        record = {"pid": pid} if type(pid) is int else "invalid"
    except FileNotFoundError:
        record = "missing"
    except (OSError, ValueError, KeyError, TypeError):
        record = "unreadable"

    # Query only our executable names. Never publish command lines or the
    # runtime record, which sits alongside the synthetic profile credential.
    args, env = windows_powershell()
    command = ("$rows = @(Get-Process -Name junban-desktop,junban-plugin-host,Junban-*-installer "
               "-ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{name=$_.ProcessName; "
               "pid=$_.Id; tid=$_.Threads[0].Id} }); ConvertTo-Json -InputObject $rows -Compress")
    try:
        output = subprocess.run([*args, "-Command", command], env=env, capture_output=True, text=True,
                                check=True, timeout=15)
        processes = json.loads(output.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        processes = None
    if processes is not None:
        user = c.windll.user32
        user.GetThreadDesktop.restype = c.c_void_p
        for row in processes:
            thread = row.pop("tid")
            desk = user.GetThreadDesktop(thread) if thread else None
            name, size = c.create_unicode_buffer(256), c.c_uint32()
            if not desk or not user.GetUserObjectInformationW(c.c_void_p(desk), 2, name, c.sizeof(name), c.byref(size)):
                row["desktop"] = "unavailable"
            else:
                row["desktop"] = ("trial" if name.value.startswith("Junban-") else
                                  "default" if name.value.casefold() == "default" else "other")
    return {"files": files, "runtime": record, "processes": processes}

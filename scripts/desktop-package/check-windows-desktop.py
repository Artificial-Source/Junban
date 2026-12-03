"""On the hosted runner, verify desktop inheritance and recovery from a failed child."""
import ctypes as c
import json
import subprocess
import sys
import tempfile
from pathlib import Path


def desktops():
    user = c.windll.user32
    user.OpenInputDesktop.restype = user.GetThreadDesktop.restype = c.c_void_p
    active = user.OpenInputDesktop(0, False, 1)  # DESKTOP_READOBJECTS
    try:
        names = []
        for handle in (active, user.GetThreadDesktop(c.windll.kernel32.GetCurrentThreadId())):
            name = c.create_unicode_buffer(256)
            size = c.c_uint32()
            if not user.GetUserObjectInformationW(c.c_void_p(handle), 2, name, c.sizeof(name), c.byref(size)):
                raise c.WinError()
            names.append(name.value)
        return names
    finally:
        if active:
            user.CloseDesktop(c.c_void_p(active))


if __name__ == "__main__":
    if sys.argv[1] == "grandchild":
        assert not c.windll.shell32.IsUserAnAdmin(), "per-user installer would run elevated"
        Path(sys.argv[2]).write_text(json.dumps(desktops()))
    elif sys.argv[1] == "child":
        child = desktops()
        subprocess.run([sys.executable, __file__, "grandchild", sys.argv[2]], check=True)
        assert child == json.loads(Path(sys.argv[2]).read_text()), "grandchild left the test desktop"
        sys.exit(37)
    else:
        with tempfile.TemporaryDirectory() as temp:
            witness = Path(temp) / "desktop.json"
            result = subprocess.run([sys.argv[1], sys.executable, __file__, "child", witness], timeout=30)
            assert result.returncode == 37, f"child status lost: {result.returncode}"
            active, thread = json.loads(witness.read_text())
            assert active == thread and active.startswith("Junban-"), (active, thread)
            assert desktops()[0].casefold() == "default", "original desktop was not restored"

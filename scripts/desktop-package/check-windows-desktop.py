"""On the hosted runner, verify desktop inheritance and recovery from a failed child."""
import json
import subprocess
import sys
import tempfile
from pathlib import Path


from windows_shell import desktops, private_shell, shell_pid


if __name__ == "__main__":
    if sys.argv[1] == "grandchild":
        assert shell_pid(), "NSIS cannot launch the desktop user's successor without a shell"
        Path(sys.argv[2]).write_text(json.dumps(desktops()))
    elif sys.argv[1] == "child":
        child = desktops()
        assert not shell_pid(), "unrelated shell windows could intercept the consent click"
        with private_shell():
            subprocess.run([sys.executable, __file__, "grandchild", sys.argv[2]], check=True)
        assert child == json.loads(Path(sys.argv[2]).read_text()), "grandchild left the test desktop"
        sys.exit(37)
    else:
        with tempfile.TemporaryDirectory() as temp:
            witness = Path(temp) / "desktop.json"
            result = subprocess.run([sys.argv[1], sys.executable, "-B", __file__, "child", witness], timeout=30)
            assert result.returncode == 37, f"child status lost: {result.returncode}"
            active, thread = json.loads(witness.read_text())
            assert active == thread and active.startswith("Junban-"), (active, thread)
            assert desktops()[0].casefold() == "default", "original desktop was not restored"

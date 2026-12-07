"""Shared launcher for installed Linux measurements; never borrows the login session."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

QA = Path(__file__).resolve().parents[1] / 'desktop-qa'


def scratch():
    # Keep the caller's path short: DBus and X11 require Unix-domain sockets.
    path = Path(os.environ['TMPDIR']).resolve(strict=True)
    if path == Path('/tmp') or path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
        raise ValueError('TMPDIR must be a private, owner-only scratch directory')
    return path


def exact_revision(value):
    if not re.fullmatch('[0-9a-f]{40}', value):
        raise ValueError('expected full 40-character source commit')
    return value


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def verified_deb(revision, deb, receipt):
    # The receipt belongs to the *builder*, never generated from the DEB by
    # the observer. This is the existing desktop-qa candidate-inputs format.
    artifact = Path(deb).resolve(strict=True)
    data = json.loads(Path(receipt).read_bytes())
    if data['source'] != exact_revision(revision) or data['sha256']['installer'] != digest(artifact):
        raise ValueError('installer/revision mismatch with build receipt')
    return artifact, data['sha256']['installer']


def require_native(snapshot):
    forbidden = {'node', 'nodejs', 'npm', 'npx', 'pnpm', 'vite', 'playwright'}
    for process in snapshot['processes']:
        if process['executable'] in forbidden:
            raise ValueError('non-release process in installed desktop tree: ' + process['executable'])


@contextlib.contextmanager
def install(deb):
    with tempfile.TemporaryDirectory(dir=Path.home() / '.cache', prefix='junban-opt-install.') as tmp:
        root = Path(tmp) / 'root'
        subprocess.run(['bash', QA / 'install-prefix.sh', deb, root], check=True)
        yield root / 'usr/bin/junban-desktop'


def x11(command, **streams):
    # Do not pass through compositor sockets, inherited profile/credential overrides,
    # WebKit flags, the user's audio server, or other login-session settings.
    env = dict(PATH=os.environ['PATH'], TMPDIR=str(scratch()), HOME=str(Path.home()), LANG='C.UTF-8')
    return subprocess.run(['bash', QA / 'x11-session.sh', '/usr/bin/python3', '-B', *command],
                          env=env, **streams).returncode

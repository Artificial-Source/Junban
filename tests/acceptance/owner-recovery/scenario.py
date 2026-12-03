"""Private worker for run.py. The supervisor supplies a fresh working directory."""

from contextlib import closing, contextmanager, ExitStack
import errno
import hashlib
import http.client
import json
import os
from pathlib import Path
import runpy
import shutil
import signal
import socket
import subprocess
import sys
import time
from types import SimpleNamespace
import uuid

REPO = Path(__file__).resolve().parents[3]
fixture = SimpleNamespace(**runpy.run_path(str(REPO / 'scripts/check-phase5-conformance.py')))
ITERATIONS = 8


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def refused(address):
    with socket.socket() as sock:
        sock.settimeout(1)
        return sock.connect_ex(('127.0.0.1', int(address.split(':')[1]))) == errno.ECONNREFUSED


def check_staging(profile):
    # backups/pre-migration may contain intentional snapshots. The backup,
    # rollback, restore candidate and transfer staging files start with a dot.
    for area in ('backups', 'transfers'):
        for entry in (profile / area).glob('.*'):
            raise RuntimeError(f'{profile.name}/{area} retained {entry.name}')
    require(not any((profile / 'plugins/staging').glob('*')), 'plugin staging not empty')


@contextmanager
def owner(bins, profile, address='127.0.0.1:0', *, crash=False):
    proc = subprocess.Popen([bins.server, '--bind', address, '--data-dir', profile,
                             '--web-dir', bins.web_dir], stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL)
    record = {}

    def ready():
        require(proc.poll() is None, f'{profile.name}: owner exited at startup ({proc.returncode})')
        try:
            current = json.loads((profile / 'runtime.json').read_bytes())
        except (FileNotFoundError, json.JSONDecodeError):
            return False
        if current['pid'] != proc.pid:  # A killed owner may leave its record behind.
            return False
        record.update(current)
        return True

    try:
        fixture.poll_until(15, ready, f'{profile.name}: no new runtime record')
        address = record['address']
        require(address.startswith('127.0.0.1:'), 'owner did not bind loopback')
        require(not fixture.lock_is_free(profile), 'running owner does not hold the profile lock')
        yield proc, record
    finally:
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=15)
    require(proc.returncode == (-signal.SIGKILL if crash else 0),
            f'{profile.name}: unexpected owner exit ({proc.returncode})')
    fixture.poll_until(5, lambda: refused(address), f'listener still open: {address}')
    if crash:
        require(fixture.lock_is_free(profile), 'profile lock survived SIGKILL')
    else:
        fixture.assert_lock_clean(profile, label=profile.name)
    check_staging(profile)


def sample(pid):
    proc = Path('/proc') / str(pid)
    rss = next(line for line in (proc / 'status').read_text().splitlines() if line.startswith('VmRSS:'))
    return {'owner_pid': pid, 'rss_kib': int(rss.split()[1]), 'open_fds': sum(1 for _ in (proc / 'fd').iterdir())}


def call(client, tool, *, error=None, **args):
    result = client.call(tool, args)
    code = result.value.get('error', {}).get('code')
    require(result.ok == (error is None) and code == error,
            f'{tool}: expected {error or "success"}, received {code or "success"}')
    return result.value


def snapshot(client):
    page = call(client, 'list_tasks', limit=100)
    sync = call(client, 'get_sync_state')
    require(not page.get('next_cursor') and page['revision'] == sync['revision'], 'incomplete task snapshot')
    return sync, sorted(page['tasks'], key=lambda task: task['id'])


def cli(bins, profile):
    return fixture.CliRunner(bins, name=profile.name, data_dir=profile, server_url=None,
                             credential_file=None, secrets=set())


def auth(bins, profile, *args):
    result = fixture.run_checked([bins.cli, '--json', '--data-dir', profile, 'auth', *args], timeout=10)
    require(result.returncode == 0, f'auth {args[0]} failed ({result.returncode})')
    fixture.assert_no_secrets(result.stdout + result.stderr, set(), where='auth command')
    return json.loads(result.stdout)


@contextmanager
def send_create(address, headers, title, key):
    with closing(http.client.HTTPConnection(address, timeout=5)) as conn:
        conn.request('POST', '/api/v1/tasks', json.dumps({'title': title}), headers={
            **headers, 'Content-Type': 'application/json', 'Origin': f'http://{address}', 'Idempotency-Key': key,
        })
        yield conn


def create(address, headers, title, key):
    with send_create(address, headers, title, key) as conn:
        with conn.getresponse() as response:
            require(response.status == 201, f'create/replay returned HTTP {response.status}')
            body = response.read()
    event = json.loads(body)['event']
    require(event['operation_id'] == key, 'receipt did not identify its request')
    return {'title': title, 'task_id': str(uuid.UUID(event['primary']['id'])), 'operation_id': key,
            'revision': event['revision'], 'receipt_sha256': hashlib.sha256(body).hexdigest()}


def interrupted_task(original, observed, title):
    old_sync, old_tasks = original
    sync, tasks = observed
    matches = [task for task in tasks if task['title'] == title]
    require([task for task in tasks if task['title'] != title] == old_tasks,
            'interrupted write changed earlier tasks')
    require(len(matches) <= 1 and sync['event_epoch'] == old_sync['event_epoch'] and
            sync['revision'] == old_sync['revision'] + len(matches),
            'interrupted write did not leave either zero or one commit')
    if matches:
        require(matches[0]['revision'] == sync['revision'] and
                all(task['id'] != matches[0]['id'] for task in old_tasks),
                'interrupted task has the wrong revision or reuses an earlier ID')
        return matches[0]
    return None


def crash_and_reconnect(bins, source, files, report):
    token_file = Path.cwd() / 'client.token'
    ledger = Path.cwd() / 'committed.json'
    local = cli(bins, source)
    with ExitStack() as clients:
        with owner(bins, source, crash=True) as (proc, first):
            address = first['address']
            principal = auth(bins, source, 'create', '--name', 'recovery client', '--scope', 'read',
                             '--scope', 'write', '--write-token', token_file)
            token = token_file.read_text().strip()
            headers = {'Authorization': 'Bearer ' + token}
            mcp = clients.enter_context(closing(fixture.McpRunner(
                bins, data_dir=source, server_url=f'http://{address}', credential_file=token_file,
                export_dir=files, secrets={token})))
            initial = call(mcp, 'get_sync_state')
            # Keep an admitted event stream open across the writes and abrupt exit.
            with closing(http.client.HTTPConnection(address, timeout=5)) as stream:
                stream.request('GET', f'/api/v1/events?event_epoch={initial["event_epoch"]}&since={initial["revision"]}',
                               headers={**headers, 'Accept': 'text/event-stream'})
                with stream.getresponse() as response:
                    require(response.status == 200 and response.headers.get_content_type() == 'text/event-stream',
                            'event stream was not admitted')
                    committed = []
                    before = sample(proc.pid)
                    start = time.monotonic()
                    for i in range(ITERATIONS):
                        row = create(address, headers, f'Committed task {i + 1}', str(uuid.uuid4()))
                        require(row['revision'] == initial['revision'] + i + 1, 'unexpected commit revision')
                        task = call(mcp, 'get_task', task_id=row['task_id'])
                        require(task['id'] == row['task_id'] and task['title'] == row['title'], 'MCP missed commit')
                        committed.append(row)
                    report['sample'] = {'iterations': len(committed), 'duration_seconds': time.monotonic() - start,
                                        'before': before, 'after': sample(proc.pid)}
                    title, key = 'Task sent just before exit', str(uuid.uuid4())
                    ledger.write_text(json.dumps({'commits': committed, 'unacknowledged': [title, key]}))
                    original = snapshot(local)
                    # Send the entire request, but take no receipt or other observation
                    # between send and kill. Either side of the commit is legitimate.
                    with send_create(address, headers, title, key):
                        proc.kill()
                        proc.wait(timeout=5)

        # No runtime metadata is removed by the test. Reclaim on the same port so
        # the still-running remote MCP process must reconnect to a different owner.
        with owner(bins, source, address) as (_, second):
            require(first['instance_id'] != second['instance_id'], 'owner instance did not change')
            reclaimed = snapshot(mcp)
            recorded = json.loads(ledger.read_bytes())
            committed = recorded['commits']
            title, key = recorded['unacknowledged']
            found = interrupted_task(original, reclaimed, title)
            require(sorted((row['task_id'], row['title']) for row in committed) ==
                    [(task['id'], task['title']) for task in original[1]],
                    'reclaimed task inventory did not match recorded IDs and titles')
            for row in committed:
                require(create(address, headers, row['title'], row['operation_id']) == row,
                        f'changed receipt for operation {row["operation_id"]}')
            require(snapshot(local) == reclaimed, 'replaying earlier receipts changed the workspace')
            receipt = create(address, headers, title, key)
            applied = snapshot(mcp)
            task = interrupted_task(original, applied, title)
            require(task is not None and task['id'] == receipt['task_id'] and
                    task['revision'] == receipt['revision'], 'replay did not identify exactly one commit')
            if found is not None:
                require(applied == reclaimed, 'replay changed an already committed task')

        # If the interrupted write was not committed, its first receipt was issued
        # by the reclaimed owner. Verify that receipt too, outside that process.
        with owner(bins, source, address):
            require(create(address, headers, title, key) == receipt and snapshot(mcp) == applied,
                    'interrupted write receipt or effect changed across restart')
            report['interrupted_write'] = {'committed_at_reclaim': found is not None, 'receipt': receipt}
            auth(bins, source, 'revoke', principal['id'], '--confirm', 'revoke')
            call(mcp, 'list_tasks', error='authentication_required')
            report['source'] = {'commits': committed, 'before_instance': first['instance_id'],
                                'reclaimed_instance': second['instance_id'], 'reconnected_mcp_pid': mcp.process.pid,
                                'post_revocation_error': 'authentication_required'}
            call(local, 'export_tasks', format='markdown', output_path=str(files / 'tasks.md'))
            call(local, 'create_backup', output_path=str(files / 'source.junban-backup'))
            backed_up = snapshot(local)
    require(mcp.process.returncode == 0, f'MCP did not exit cleanly ({mcp.process.returncode})')
    return backed_up


def import_and_restore(bins, target, files, backed_up, report):
    local = cli(bins, target)
    backup = files / 'source.junban-backup'
    inventory = fixture.validate_backup_artifact(backup)
    source_sync, source_tasks = backed_up
    require(inventory['revision'] == source_sync['revision'] and inventory['task_count'] == len(source_tasks),
            'backup inventory did not match live workspace')
    with owner(bins, target):
        marker = 'Only in destination'
        call(local, 'create_task', title=marker)
        before = snapshot(local)
        document = (files / 'tasks.md').read_text()
        preview = call(local, 'preview_import', format='markdown', content=document)
        args = {'format': 'markdown', 'fingerprint': preview['content_fingerprint']}
        # A blank separator is invalid in a marked native Markdown export.
        changed = document.rstrip('\n') + '\n- [ ] Added after preview\n'
        edited = call(local, 'preview_import', format='markdown', content=changed)
        require(edited['drafts'][-1]['title'] == 'Added after preview', 'edited import did not add the new task')
        call(local, 'apply_import', **args, content=changed, error='conflict')
        require(snapshot(local) == before, 'rejected import changed destination data or revision')
        call(local, 'apply_import', **args, content=document)
        imported = snapshot(local)
        titles = sorted(task['title'] for task in imported[1])
        require(titles == sorted([marker] + [task['title'] for task in source_tasks]), 'portable import lost tasks')

        # A copy truncated during transfer is invalid. Do not alter the real backup.
        incomplete = files / 'incomplete.junban-backup'
        shutil.copyfile(backup, incomplete)
        os.truncate(incomplete, incomplete.stat().st_size - 1)
        call(local, 'restore_backup', input_path=str(incomplete), confirm='restore', error='validation_error')
        require(snapshot(local) == imported, 'rejected restore changed destination data or revision')
        check_staging(target)
        result = call(local, 'restore_backup', input_path=str(backup), confirm='restore')
        require(result['restart_required'] is True, 'restore did not request restart')
    with owner(bins, target):
        restored_sync, restored = snapshot(local)
        require(restored == source_tasks and restored_sync['revision'] == source_sync['revision'],
                'restored tasks or revision differed from source backup')
        require(restored_sync['event_epoch'] not in (source_sync['event_epoch'], imported[0]['event_epoch']),
                'restore did not establish a new stream epoch')
    require({p.name for p in files.iterdir()} == {'tasks.md', backup.name, incomplete.name},
            'transfer output directory retained extra files')
    report['destination'] = {'invalid_import': 'conflict', 'after_rejected_import': before[0],
                             'imported_titles': titles, 'invalid_restore': 'validation_error',
                             'after_rejected_restore': imported[0], 'backup': inventory,
                             'restored': restored_sync, 'restored_ids': [task['id'] for task in restored]}


def main():
    bins = fixture.Binaries(*map(Path, sys.argv[1:]))
    root = Path.cwd()
    require(not any(root.iterdir()), 'use run.py with a disposable working directory')
    source, target, files = (root / name for name in ('source', 'destination', 'outputs'))
    for path in (source, target, files):
        path.mkdir(mode=0o700)
    report = {'binary_sha256': {name: fixture.sha256_file(getattr(bins, name)) for name in ('server', 'cli', 'mcp')}}
    backed_up = crash_and_reconnect(bins, source, files, report)
    import_and_restore(bins, target, files, backed_up, report)
    for profile in (source, target):
        fixture.assert_lock_clean(profile, label=profile.name)
        check_staging(profile)
    report['released_profiles'] = [source.name, target.name]
    (root / 'result.json').write_text(json.dumps(report))


if __name__ == '__main__':
    main()

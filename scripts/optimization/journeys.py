#!/usr/bin/env python3
"""Run real hosted, attached-automation and recovery journeys on fresh copies of published personas."""
import argparse
from collections import defaultdict
import importlib
import json
import os
from pathlib import Path
import select
import shutil
import signal
import statistics
import subprocess
import tempfile
import time
from urllib.parse import urlencode
import uuid

from personas import owner, digest, dogfood

conformance = importlib.import_module('check-phase5-conformance')
bench = importlib.import_module('bench-hosted-server')
HERE = Path(__file__).resolve().parent


def timed(fn, *args, **kwargs):
    start = time.perf_counter_ns()
    result = fn(*args, **kwargs)
    return result, (time.perf_counter_ns() - start) / 1e6


def get(server, path):
    return server.expect('GET', '/api/v1/' + path, 200)[0]


def pss(pid):
    for line in Path(f'/proc/{pid}/smaps_rollup').read_text().splitlines():
        if line.startswith('Pss:'):
            return int(line.split()[1]) * 1024
    raise ValueError('Missing Linux PSS')


def ready_for_interactions(server, name):
    if name != 'light':
        dogfood.wait_contributions(server, 'pomodoro', {
            ('command', 'pause'), ('command', 'reset'), ('command', 'skip'), ('command', 'start'),
            ('status', 'status'), ('view', 'timer'),
        })


def browser_sample(engine, server, root, package_root, persona):
    # The invoking shell may belong to a physical Wayland session.
    runtime = root / 'run'
    runtime.mkdir(mode=0o700)
    env = {**os.environ, 'HOME': str(root), 'XDG_CONFIG_HOME': str(root / 'config'),
           'XDG_CACHE_HOME': str(root / 'cache'), 'XDG_DATA_HOME': str(root / 'data'),
           'XDG_RUNTIME_DIR': str(runtime), 'XDG_STATE_HOME': str(root / 'state'), 'GDK_BACKEND': 'x11',
           'XDG_SESSION_TYPE': 'x11',
           'GIO_USE_VFS': 'local', 'GVFS_DISABLE_FUSE': '1', 'GTK_USE_PORTAL': '0',
           'JUNBAN_BENCH_RECEIPT': str(root / 'browser.json'),
           'PLAYWRIGHT_BROWSERS_PATH': os.environ.get('PLAYWRIGHT_BROWSERS_PATH', str(Path.home() / '.cache/ms-playwright'))}
    for key in ('DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'DBUS_SESSION_BUS_ADDRESS', 'AT_SPI_BUS_ADDRESS',
                'DBUS_STARTER_ADDRESS', 'DBUS_STARTER_BUS_TYPE', 'PULSE_SERVER', 'PIPEWIRE_REMOTE'):
        env.pop(key, None)
    cmd = ['xvfb-run', '-a', '-s', '-screen 0 1440x1000x24 -nolisten tcp', 'dbus-run-session', '--',
           'node', str(HERE / 'browser.mjs'), engine, str(package_root)]
    read_fd, write_fd = os.pipe()
    with os.fdopen(read_fd, 'rb') as checkpoints, (root / 'browser.stderr').open('w+') as err:
        with os.fdopen(write_fd, 'wb') as writer:
            env['JUNBAN_BENCH_SIGNAL_FD'] = str(writer.fileno())
            child = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=err, stderr=err,
                                     pass_fds=(writer.fileno(),), env=env, text=True, start_new_session=True)
        def checkpoint(marker):
            if not select.select([checkpoints], [], [], 90)[0] or checkpoints.readline().strip() != marker.encode():
                raise ValueError(f'{engine} failed to reach {marker}')
        try:
            checkpoint('ready')
            server.start(existing_profile=True)
            child.stdin.write(json.dumps({'origin': server.base_url, 'token': server.token}) + '\n')
            child.stdin.flush()
            checkpoint('usable')
            first = (time.perf_counter_ns() - server.spawn_started_ns) / 1e6
            ready_for_interactions(server, persona)
            child.communicate(input='continue\n', timeout=240)
            if child.returncode:
                raise ValueError(f'{engine} journey failed')
            result = json.loads((root / 'browser.json').read_bytes())
            result['readings']['owner_to_usable'] = first
            return result
        except Exception:
            err.flush()
            err.seek(0)
            # Keep actionable locator diagnostics without leaking transient connection credentials.
            details = err.read().replace(server.token, '[redacted]') if server.token else err.read()
            print(details[-3000:], flush=True)
            raise
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(5)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()


def automation(server, binaries, root, manifest):
    readings, loops = {}, defaultdict(list)
    identity = {}
    def cli(*args):
        p = subprocess.run([binaries.cli, '--json', '--data-dir', server.profile, *args],
                           capture_output=True, timeout=120)
        if p.returncode:
            raise ValueError(f'CLI {args[:2]}: {json.loads(p.stdout)["error"]["code"]}')
        return json.loads(p.stdout)
    credential = root / 'scoped-token'
    cli('auth', 'create', '--name', 'journey', '--scope', 'read', '--scope', 'write', '--write-token', credential)
    mcp, readings['mcp_initialize'] = timed(conformance.McpRunner, binaries, data_dir=server.profile,
            server_url=server.base_url, credential_file=credential, export_dir=root, secrets=server.secrets)
    def call(tool, body):
        r = mcp.call(tool, body)
        if not r.ok:
            raise ValueError(f'MCP {tool}: {r.value["error"]["code"]}')
        return r.value
    def record_rows(key, tasks):
        ids = [task['id'] for task in tasks]
        if identity.setdefault(key, ids) != ids:
            raise ValueError(f'Unstable ordered results within {key} query loop')
    def query():
        for key, params in [('today', {'view':'today'}), ('project', {'project_id':manifest['board_id']}),
                            ('search', {'search':'Prepare launch brief'}), ('miss', {'search':'no-matching-text-987'})]:
            result, ms = timed(get, server, 'tasks?' + urlencode(dict(params, limit=50)))
            if bool(result['tasks']) != (key != 'miss'):
                raise ValueError(f'Unexpected API {key} results')
            loops['api_' + key].append(ms)
            record_rows('api_' + key, result['tasks'])
    try:
        for _ in range(10):
            rows, ms = timed(cli, 'task', 'list', '--view', 'today')
            if not rows['tasks']:
                raise ValueError('Empty CLI Today')
            loops['cli_today'].append(ms)
            record_rows('cli_today', rows['tasks'])
            for name, params in [('list', {'view':'today', 'limit':25}), ('search', {'search':'Prepare launch brief'})]:
                rows, ms = timed(call, 'list_tasks', params)
                if not rows['tasks']:
                    raise ValueError(f'Empty MCP {name}')
                loops['mcp_' + name].append(ms)
                record_rows('mcp_' + name, rows['tasks'])
            query()
        selected = call('list_tasks', {'status':'pending','limit':25})
        ids = [r['id'] for r in selected['tasks']]
        schedule = {'due_date': '2035-02-12'}
        if any(r.get('due_date') == schedule['due_date'] for r in selected['tasks']):
            raise ValueError('Bulk fixture would permit a no-op')
        receipt, readings['mcp_bulk_25'] = timed(call, 'bulk_tasks', {
            'task_ids': ids, 'action': {'type': 'schedule', 'schedule': schedule}})
        if (len(set(ids)) != 25 or set(receipt['event']['affected']['task_ids']) != set(ids)
                or receipt['event']['revision'] <= selected['revision']):
            raise ValueError('Unexpected bulk receipt')
        for task in ids:
            if call('get_task', {'task_id':task})['due_date'] != schedule['due_date']:
                raise ValueError('Bulk change not durable')
        memory = pss(mcp.process.pid)
    finally:
        mcp.close()
    readings.update((k, statistics.median(v)) for k, v in loops.items())
    return {'readings': readings, 'loop_ms': loops, 'mcp_pss_bytes': memory, 'identity':identity}


def recovery(server, root, manifest):
    readings = {}
    recurring = get(server, 'tasks?search=Weekly%20review')['tasks']
    recurring_id, = [t['id'] for t in recurring if t['title'] == 'Weekly review']
    completed_id = get(server, 'tasks?status=completed&limit=1')['tasks'][0]['id']
    def witnesses():
        task = get(server, f'tasks/{recurring_id}')
        completed = get(server, f'tasks/{completed_id}')
        comments = get(server, f'tasks/{recurring_id}/comments')['comments']
        if not task['recurrence_rule'] or not task['remind_at'] or not comments or completed['status'] != 'completed':
            raise ValueError('Missing restore witnesses')
        return task['recurrence_rule'], task['remind_at'], completed['completed_at'], comments
    before = witnesses()
    plugin = get(server, 'plugins/pomodoro') if manifest['persona'] != 'light' else None
    headers = bench.auth_headers(server.token, server.address, server.base_url, mutation=False)
    expected = manifest['pending'] + manifest['completed']
    files = {}
    for name, route in [('export', 'exports/tasks?format=json'), ('backup', 'backup')]:
        path = root / name
        _, _, readings[name], files[name] = bench.stream_response_to_file(
            'GET', f'{server.base_url}/api/v1/{route}', path, headers=headers, expect_statuses={200})
        if name == 'export':
            bench.validate_json_export_file(path, expected_task_count=expected)
        else:
            bench.validate_backup_artifact_file(path)
    title = 'Post-backup restore witness'
    server.expect('POST', '/api/v1/tasks', 201, operation_id=str(uuid.uuid4()), body={'title':title})
    headers = bench.auth_headers(server.token, server.address, server.base_url, mutation=True)
    headers['Content-Type'] = 'application/octet-stream'
    response, readings['restore'], _ = bench.stream_file_as_request_body('POST',
        f'{server.base_url}/api/v1/backup/restore', root/'backup', headers=headers, expect_statuses={200})
    if response.get('restart_required') is not True:
        raise ValueError('Restore did not reach restart boundary')
    server.stop()
    server.start(existing_profile=True)
    if get(server, 'tasks?' + urlencode({'search':title}))['tasks']:
        raise ValueError('Restore retained newer task')
    bench.stream_response_to_file('GET', f'{server.base_url}/api/v1/exports/tasks?format=json',
        root/'restored', headers=bench.auth_headers(server.token, server.address, server.base_url, mutation=False),
        expect_statuses={200})
    export_sha = digest(root/'export')
    if digest(root/'restored') != export_sha:
        raise ValueError('Restored export differs from original')
    if before != witnesses():
        raise ValueError('Restored recurrence, reminder, comments or completion changed')
    if plugin:
        restored = get(server, 'plugins/pomodoro')
        if (restored['desired_enabled'] or restored['runtime_state'] != 'disabled'
                or restored['activation_epoch'] != plugin['activation_epoch'] + 1
                or restored['package_sha256'] != plugin['package_sha256']):
            raise ValueError('Restored plugin reverification fence mismatch')
    return {'readings': readings, 'transfer_bytes': files, 'identity': {'export_sha256': export_sha}}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--build', action='append', nargs=3, required=True, metavar=('REVISION','BIN_DIR','DIST'))
    p.add_argument('--package-root', type=Path, required=True, help='checkout with pinned Playwright installed')
    p.add_argument('--personas', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--samples', type=int, default=5)
    p.add_argument('--persona', nargs='+', choices=['light','heavy','extreme'], default=['light','heavy','extreme'])
    p.add_argument('--surface', nargs='+', choices=['chromium','webkit','automation','data'],
                   default=['chromium','webkit','automation','data'])
    args = p.parse_args()
    if args.output.resolve().is_relative_to(args.personas.resolve()):
        p.error('Results cannot be written into the shared persona tree')
    if args.samples < 1:
        p.error('Expected at least one launch per build')
    if os.environ.get('JUNBAN_CREDENTIAL_FILE'):
        p.error('Unset JUNBAN_CREDENTIAL_FILE; use only the disposable profile credentials')
    os.umask(0o077)
    os.environ['TZ'] = 'UTC'
    args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    builds = [(rev, Path(b).resolve(), Path(d).resolve()) for rev,b,d in args.build]
    provenance = [{'revision':rev, 'binary_sha256': {f:digest(b/f) for f in ['junban','junban-server','junban-mcp','junban-plugin-host']},
                   'web_manifest_sha256':digest(d/'.vite/manifest.json')} for rev,b,d in builds]
    metadata = {
        'collector_host': bench.host_metadata(HERE.parents[1]),
        'collector_sha256': {f: digest(HERE / f) for f in ('browser.mjs', 'journeys.py', 'personas.py')},
        'builds': provenance,
        'node': subprocess.check_output(['node', '-v'], text=True).strip(),
        'pnpm': subprocess.check_output(['pnpm', '--version'], text=True).strip(),
        'args': vars(args),
    }
    (args.output/'environment.json').write_text(json.dumps(metadata, default=str, indent=2))
    for name in args.persona:
        seed = args.personas / name
        manifest = json.loads((seed/'manifest.json').read_text())
        for f, h in manifest['files'].items():
            if digest(seed/'profile'/f) != h:
                raise ValueError(f'Corrupt {name} input')
        for surface in args.surface:
            for n in range(args.samples):
                for rev,b,d in (builds if n % 2 == 0 else reversed(builds)):
                    with tempfile.TemporaryDirectory(dir=args.output) as temp:
                        root = Path(temp)
                        profile = shutil.copytree(seed/'profile', root/'profile')
                        server = owner(b,d,profile,root)
                        try:
                            if surface in ('chromium','webkit'):
                                result = browser_sample(surface,server,root,args.package_root.resolve(),name)
                            else:
                                server.start(existing_profile=True)
                                ready_for_interactions(server, name)
                                if surface == 'data':
                                    result = recovery(server,root,manifest)
                                else:
                                    binaries = conformance.Binaries(b/'junban-server',b/'junban',b/'junban-mcp',d)
                                    result = automation(server,binaries,root,manifest)
                            result['owner_pss_bytes'] = pss(server.process.pid)
                            if name != 'light' and surface != 'data':
                                plugin = get(server, 'plugins/pomodoro')
                                if not plugin['desired_enabled'] or plugin['runtime_state'] != 'active':
                                    raise ValueError('Workload lost its active plugin')
                            result['owner_day'] = get(server, 'tasks?limit=1')['as_of_date']
                        finally:
                            server.stop()
                    result.update(revision=rev, persona=name, profile_sha256=manifest['files']['junban.sqlite3'], surface=surface, sample=n+1)
                    with (args.output/'samples.jsonl').open('a') as f:
                        print(json.dumps(result, separators=(',',':')), file=f)
                    print(f'{name} {surface} {rev[:10]} sample {n+1} complete', flush=True)

if __name__ == '__main__':
    main()

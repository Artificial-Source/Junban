#!/usr/bin/env python3
"""W2-065: staged Linux release diagnostic, NOT the Phase 1 budget benchmark.

Use server + sibling junban-plugin-host built together (`cargo build --locked
--release -p junban-server -p junban-plugin-host`) and `pnpm build` dist from
that SAME source revision; install the locked Playwright Chromium beforehand.
From the matching checkout:
  python3 scripts/profile-hosted-retention.py --server target/release/junban-server \
    --web-dir dist --revision "$(git rev-parse HEAD)" --output /tmp/retention.json

Each arm starts a NEW transient user service and seeds through the same real
API, then runs two cycles on ONE PID. The second arm omits only --omit (default:
plugin). The driver, browser, downloads and reads of procfs stay outside the
unit. The unit includes all server descendants. Pre-read binaries/assets in
both arms for checksums; their cache charges may belong to another cgroup.
No allocator changes in release mode. No live profiles, redirects, downloaded
plugins or external providers. Use a disk-backed checkout, not a tmpfs.

For attribution only: repeat with --probe arena-one (only MALLOC_ARENA_MAX=1
changes) or --probe massif (Valgrind + vgdb, prefer exact release build with
separate debug symbols; keep symbols for bundled SQLite too). These are NOT
release measurements. Arena sensitivity is not a count of free pages. Massif
replaces the allocator: its live allocation stacks can distinguish SQLite
pager/app/stream allocations, not glibc free arena pages. Unresolved frames
remain unknown. Compare instrumented vs uninstrumented only by stage/shape.
An exact per-connection SQLITE_DBSTATUS_CACHE_USED or Tokio task count is not
exported by this release; do not query a second connection or equate threads
with tasks. Request sampler counters from those owners if stacks cannot resolve
retention. Do not trim on requests or change production cache policy.

After a specific owner fix, run the identical command on separately matched
before/after builds (same host, allocator, seed, browser, omission and batch).
Separately use scripts/bench-hosted-server.py --mode phase1 --server ...
--web-dir ... --output ... on the composed product WITHOUT --quick. Only that
frozen five-sample workload tests the 24/32 MiB cgroup current/peak contract.
"""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import datetime as d
import hashlib
import http.client
import json
import os
from pathlib import Path
import platform
from queue import SimpleQueue
import re
import secrets
import select
import shutil
import subprocess
import sys
import tempfile
import time
import uuid


ROOT = Path(__file__).resolve().parents[1]
CGROOT = Path('/sys/fs/cgroup')
PROC = Path('/proc')
SETTLE_SECONDS = 5


class DiagnosticError(Exception):
    """Message is safe to include in evidence; never include HTTP bodies/headers."""


class RetryableStorageUnavailable(DiagnosticError):
    """The fixture owner explicitly signaled retryable storage backpressure."""


def require(condition, message):
    if not condition:
        raise DiagnosticError(message)


def sha(path):
    with path.open('rb') as src:
        h = hashlib.sha256()
        while chunk := src.read(1 << 20):
            h.update(chunk)
        return h.hexdigest()


def artifacts(server, web):
    sidecar = server.with_name('junban-plugin-host')
    require(server.name == 'junban-server' and os.access(server, os.X_OK), 'release server missing')
    require(sidecar.is_file() and os.access(sidecar, os.X_OK), 'matching sibling plugin host missing')
    index = web / 'index.html'
    require(index.is_file(), 'production dist/index.html missing')
    require(re.search(r'<script[^>]+src="/?(?:\./)?assets/[^"/]+\.js"', index.read_text()),
            'production dist script missing')
    digest = hashlib.sha256()
    for file in sorted(web.rglob('*')):
        require(not file.is_symlink(), 'web build contains symlink')
        if file.is_file():
            digest.update(os.fsencode(file.relative_to(web)) + b'\0' + bytes.fromhex(sha(file)))
    return {'server_sha256': sha(server), 'sidecar_sha256': sha(sidecar),
            'web_tree_sha256': digest.hexdigest(), 'sampler_sha256': sha(Path(__file__))}


class Api:
    def __init__(self, port, token):
        self.port = port
        self.origin = f'http://127.0.0.1:{port}'
        self.token = token

    def __call__(self, path, body=None, method='GET', *, operation_id=None):
        # No proxy environment, URL resolution, redirects, or external endpoint.
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=8)
        headers = {'Authorization': 'Bearer ' + self.token}
        if method != 'GET':
            headers.update({'Origin': self.origin, 'Idempotency-Key': operation_id or str(uuid.uuid4())})
        if body is not None:
            headers['Content-Type'] = 'application/json'
        try:
            conn.request(method, '/' if path == '/' else '/api/v1' + path,
                         body=None if body is None else json.dumps(body), headers=headers)
            response = conn.getresponse()
            if response.status not in (200, 201, 204):
                # Only report known classifications; upstream messages, field
                # details, fixture UUIDs, query strings and headers stay private.
                try:
                    error = json.loads(response.read(4096))['error']
                    code = error['code']
                    if response.status == 503 and code == 'storage_unavailable' and error.get('retryable') is True:
                        raise RetryableStorageUnavailable('fixture storage temporarily unavailable')
                except (ValueError, KeyError, TypeError):
                    code = None
                if code not in ('maintenance_mode', 'storage_unavailable', 'recovery_mode',
                                'restart_required', 'recovery_required', 'validation_error'):
                    code = 'other'
                route = re.sub(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',
                               '{id}', path.split('?')[0])
                raise DiagnosticError(f'fixture HTTP {method} {route}: {response.status} {code}')
            data = response.read()
            return json.loads(data) if data and path != '/' else None
        finally:
            conn.close()


# Original ScreenQA fixture; only transport and return projection differ.
def seed(api):
    def post(path, body=None):
        return api(path, body, 'POST')

    def ident(path, key, **body):
        return post(path, body)['event']['snapshot'][key]['id']

    clock = d.date.fromisoformat(api('/tasks?view=today&limit=1')['as_of_date'])
    zone = api('/settings/temporal')['time_zone']

    def day(offset):
        return (clock + d.timedelta(days=offset)).isoformat()

    projects = {
        n: ident('/projects', 'project', name=n, color=c, view=v)
        for n, c, v in (
            ('Neighborhood garden', '#4a8b65', 'board'),
            ('Junban launch', '#7266d1', 'list'),
            ('Family & home', '#bc7a40', 'calendar'),
            ('Someday reading', '#517ac5', 'list'),
        )
    }
    projects['Docs workstream'] = ident('/projects', 'project', name='Docs workstream', color='#725ab1', parent_id=projects['Junban launch'])
    projects['Vacant project'] = ident('/projects', 'project', name='Vacant project', color='#657181')
    tags = {
        n: ident('/tags', 'tag', name=n, color=c)
        for n, c in (
            ('garden', '#4a8b65'), ('errands', '#bc7a40'), ('review', '#7266d1'),
            ('outside', '#517ac5'), ('waiting', '#ba5668'), ('writing', '#446e68'),
        )
    }
    sections = {
        n: ident('/sections', 'section', name=n, project_id=projects['Neighborhood garden'])
        for n in ('Backlog', 'Doing', 'Ready to plant')
    }
    tasks = {}

    def add(title, project=None, section=None, offset=None, label=None, **data):
        body = {'title': title, **data}
        if project:
            body['project_id'] = projects[project]
        if section:
            body['section_id'] = sections[section]
        if offset is not None:
            body['due_date'] = day(offset)
        if label:
            body['tag_ids'] = [tags[x] for x in label.split()]
        tasks[title] = ident('/tasks', 'task', **body)
        return tasks[title]

    parent = add(
        'Prepare seed swap for neighbors', 'Neighborhood garden', 'Doing', 0, 'garden review',
        priority=1, estimated_minutes=45,
        description='## Seed swap\n\nConfirm the **library meeting room** and bring small envelopes.\n\n- Share seedlings\n- Put labels on every tray',
    )
    for i, n in enumerate(('Print seed envelopes', 'Check room booking', 'Ask Rita about spare tables')):
        add(n, 'Neighborhood garden', 'Doing', i, 'garden', parent_id=parent)
    for i, n in enumerate((
        'Order peat-free compost', 'Wash seed trays', 'Measure raised bed', 'Water balcony planters',
        'Pick up stakes', 'Check fertilizer labels', 'Clean rain barrel', 'Label tomato seedlings',
        'Test soil pH', 'Plan watering rota', 'Check frost forecast', 'Clear shared driveway',
    )):
        opts = {'priority': i % 4 + 1, 'estimated_minutes': 15 + (i % 4) * 15, 'dread': i % 5 + 1}
        if i in (3, 10):
            opts['recurrence_rule'] = 'daily' if i == 3 else 'weekly'
        if i in (1, 3, 7):
            opts['due_time'] = {'time': f'{9+i:02}:30', 'time_zone': zone}
        add(n, 'Neighborhood garden', list(sections)[i % 3], (i % 10) - 3, 'garden outside' if i % 2 else 'garden', **opts)
    for i, n in enumerate((
        'Review release checklist', 'Draft README walkthrough', 'Check Linux installer wording',
        'Send beta tester invitations', 'Review plugin examples', 'Update frequently asked questions',
        'Write lifecycle diagram captions', 'Sort screenshots into folders', 'Confirm command-line examples',
        'Reply to accessibility feedback', 'Prepare project readme banner', 'Post beta announcement',
        'Finish changelog and proofread', 'Update localization backlog', 'Host community walkthrough',
    )):
        add(n, 'Junban launch' if i % 2 else 'Docs workstream', offset=(i % 12) - 2,
            label='writing review' if i % 3 else 'waiting', priority=i % 3 + 1,
            estimated_minutes=20 + (i % 5) * 10)
    for i, n in enumerate((
        'Pick up glasses', 'Confirm plumber appointment', 'Book ferry tickets', 'Renew council parking permit',
        'Look at pantry inventory', 'Take dog for a checkup', 'Plan Saturday lunch', 'Read library book',
        'Replace tractor belt', 'Pack reusable bags', 'Renew bicycle insurance', 'Return parcel by Friday',
        'Deal with expense receipts', 'Order dog food', 'Email school about field trip',
        'Read winter gardening guide', 'Browse local volunteer opportunities', 'Trial a sunrise lamp',
    )):
        opts = {}
        if i in (15, 16, 17):
            opts['someday'] = True
        if i == 5:
            opts['recurrence_rule'] = 'weekly'
        add(n, 'Family & home' if i % 3 == 0 else None, offset=(i % 10) - 3 if i < 11 else None,
            label='errands' if i % 2 else 'outside', priority=i % 4 + 1, **opts)
    for n in ('Print seed envelopes', 'Wash seed trays', 'Check Linux installer wording', 'Plan Saturday lunch', 'Book ferry tickets'):
        post(f'/tasks/{tasks[n]}/complete')
    for n in ('Replace tractor belt', 'Clear shared driveway'):
        post(f'/tasks/{tasks[n]}/cancel')
    for i, n in enumerate(('Prepare seed swap for neighbors', 'Water balcony planters', 'Review release checklist', 'Take dog for a checkup')):
        when = (d.datetime.now(d.timezone.utc) + d.timedelta(days=i+1, minutes=5)).isoformat(timespec='seconds').replace('+00:00', 'Z')
        post(f'/tasks/{tasks[n]}/reminders/reschedule', {'remind_at': when})
    post(f'/tasks/{parent}/comments', {'content': 'Rita confirmed a folding table; follow up on access to the room.'})
    ident('/saved_filters', 'saved_filter', name='Urgent garden work', query='p1 #garden', color='#4a8b65')
    for title, start, end in [('Planting focus', '09:00', '10:30'), ('Calls and pickup', '13:00', '14:30')]:
        post('/time-blocks', {'title': title, 'start': start, 'end': end, 'date': day(0), 'time_zone': zone})
    post('/time-slots', {'title': 'Morning focus', 'start': '08:00', 'end': '11:00', 'date': day(0), 'time_zone': zone})
    require(len(tasks) == 49, 'unexpected fixture size')
    return parent, day(0), zone


def batch(api, day):
    """Original six-worker two-phase mix: 270 logical requests plus counted backpressure retries."""
    reads = ['/tasks?view=today&limit=50', '/tasks?search=seed&limit=50', '/profile', '/catalog', '/']
    retries = SimpleQueue()

    def issue(path, body=None, method='GET'):
        operation = str(uuid.uuid4()) if method != 'GET' else None
        for attempt in range(3):
            try:
                return api(path, body, method, operation_id=operation)
            except RetryableStorageUnavailable:
                if attempt == 2:
                    raise
                retries.put(1)
                time.sleep(.025 * (attempt+1))

    def read_cycle(_):
        for path in reads:
            issue(path)

    def crud(i):
        row = issue('/tasks', {'title': f'QA post-use transient task {i}', 'due_date': day,
                             'priority': i % 4 + 1, 'estimated_minutes': 25}, 'POST')['event']['snapshot']['task']
        path = '/tasks/' + row['id']
        issue(path + '/complete', method='POST')
        issue(path + '/uncomplete', method='POST')
        issue(path, method='DELETE')

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(read_cycle, range(30)))
        list(pool.map(crud, range(30)))
    return retries.qsize()  # No producers remain after the pool joins.


def install_enable(api):
    pkg = next(v for v in api('/plugins/registry')['entries'] if v['plugin_id'] == 'pomodoro')
    api('/plugins/registry/pomodoro/install', {'version': pkg['version'],
        'expected_package_sha256': pkg['package_sha256'], 'replace_existing': False}, 'POST')
    row = api('/plugins/pomodoro')
    api('/plugins/pomodoro/grants', {'package_generation': row['package_generation'],
        'permissions': row['requested_permissions']}, 'PUT')
    api('/plugins/pomodoro/enable', method='POST')
    until(lambda: api('/plugins/pomodoro')['runtime_state'] == 'active', 'plugin not active')


# Node uses the checkout's locked Playwright, not a user tab/profile. Commands
# exchange only fixture inputs on stdin and fixed numeric observations on stdout.
BROWSER = r"""
import { chromium } from '@playwright/test';
import { createInterface } from 'node:readline';
import { open, stat } from 'node:fs/promises';
const browser = await chromium.launch({args:['--disable-background-networking',
  '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
let ctx, page, origin, access, task;
const streams = new Set();
const renders = new Map();
const empty = () => ({responses:0,httpErrors:0,streamOpens:0,externalBlocked:0});
let counts = empty(), backupBytes = 0;
const lines = createInterface({input:process.stdin, terminal:false});
const openPage = async () => {
  ctx = await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light',
    serviceWorkers:'block',acceptDownloads:true});
  await ctx.route('**/*', route => {
    const u = new URL(route.request().url());
    // Not a reproduction of a broken client's retry storm. Stop the page rather
    // than recording an unbounded or failed workload as a valid memory sample.
    if (u.origin === origin && u.pathname.endsWith('/render')) {
      const count = (renders.get(u.pathname) ?? 0) + 1;
      renders.set(u.pathname,count);
      if (count > 12) return route.abort().finally(() => page.close().catch(() => {}));
    }
    if (u.origin === origin && (u.protocol === 'http:' || u.protocol === 'blob:')) return route.continue();
    counts.externalBlocked++; return route.abort();
  });
  page = await ctx.newPage(); page.setDefaultTimeout(25000);
  page.on('response', r => {
    counts.responses++; if (r.status() >= 400) counts.httpErrors++;
    if (r.status() === 200 && r.headers()['content-type']?.startsWith('text/event-stream')) {
      streams.add(r.request()); counts.streamOpens++;
    }
  });
  for (const event of ['requestfinished', 'requestfailed']) page.on(event,r=>streams.delete(r));
  const stream = page.waitForResponse(r=>new URL(r.url()).pathname === '/api/v1/events' && r.ok());
  await page.goto(origin+'/today#access_token='+encodeURIComponent(access), {waitUntil:'domcontentloaded'});
  await Promise.all([stream, page.getByText('Prepare seed swap for neighbors',{exact:true}).first().waitFor()]);
};
try {
 for await (const line of lines) {
  const x=JSON.parse(line); backupBytes=0;
  if(x.op==='list_detail') {
    ({origin,access,task}=x); await openPage();
    await page.goto(origin+'/tasks/'+task,{waitUntil:'domcontentloaded'});
    await page.getByTestId('task-detail-surface').waitFor();
  } else if(x.op==='sse_reconnect') {
    await ctx.close(); streams.clear(); await openPage();
  } else if(x.op==='plugin') {
    await page.goto(origin+'/ext/pomodoro/timer',{waitUntil:'domcontentloaded'});
    const start = page.getByRole('main').getByRole('button',{name:'Start',exact:true});
    await Promise.all([page.waitForResponse(r=>r.ok() && r.request().method()==='POST' &&
      new URL(r.url()).pathname.includes('/actions/')), start.click()]);
    await page.goto(origin+'/today',{waitUntil:'domcontentloaded'});
    await page.getByText('Prepare seed swap for neighbors',{exact:true}).first().waitFor();
  } else if(x.op==='backup') {
    await page.goto(origin+'/settings/data',{waitUntil:'domcontentloaded'});
    const [dl]=await Promise.all([page.waitForEvent('download'),
      page.getByRole('button',{name:'Create backup',exact:true}).click()]);
    const path=await dl.path(); backupBytes=(await stat(path)).size;
    const fh=await open(path,'r'); const header=Buffer.alloc(4);
    try { await fh.read(header,0,4,0); } finally { await fh.close(); }
    if(header.toString()!=='JNBK') throw Error('not a backup');
    await dl.delete();
  } else if(x.op==='detach') {
    await ctx.close(); streams.clear();
  } else if(x.op!=='census') throw Error('unrecognized stage');
  if ([...renders.values()].some(n => n > 12)) throw Error('render budget exceeded');
  renders.clear();
  console.log(JSON.stringify({...counts,streams:streams.size,backupBytes,version:browser.version()})); counts=empty();
 }
} catch { console.log(JSON.stringify({failed:true})); process.exitCode=1; }
finally { await browser.close(); lines.close(); }
"""


@contextmanager
def browser_driver():
    proc = subprocess.Popen(['node', '--input-type=module', '-e', BROWSER], cwd=ROOT,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)

    def command(op, **args):
        proc.stdin.write(json.dumps({'op': op, **args}) + '\n')
        proc.stdin.flush()
        require(select.select([proc.stdout], [], [], 70)[0], f'browser timed out: {op}')
        line = proc.stdout.readline()
        require(line, f'browser exited: {op} (check installed locked Chromium and Playwright)')
        stats = json.loads(line)
        require(not stats.get('failed'), f'browser action did not complete: {op}')
        require(not stats['externalBlocked'], f'browser attempted external URL: {op}')
        return stats

    try:
        yield command
    finally:
        proc.stdin.close()
        try:
            proc.wait(8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        proc.stdout.close()


def until(fn, message, timeout=30):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = fn()
        if value:
            return value
        time.sleep(.05)
    raise DiagnosticError(message)


def command(*argv):
    result = subprocess.run(argv, capture_output=True, text=True, timeout=40)
    require(result.returncode == 0, f'{Path(argv[0]).name} exited {result.returncode}')
    return result.stdout.strip()


@contextmanager
def service(args, work):
    profile = work / 'profile'
    profile.mkdir(mode=0o700)
    token = secrets.token_hex(32)
    (profile / 'access-token').write_text(token + '\n')  # work dir is private too.
    os.chmod(profile / 'access-token', 0o600)
    unit = f'junban-retention-{uuid.uuid4().hex}.service'
    run = ['/usr/bin/env', '-i', 'HOME=' + str(work), 'PATH=' + os.defpath, 'LANG=C.UTF-8']
    if args.probe == 'arena-one':
        run += ['MALLOC_ARENA_MAX=1']
    if args.probe == 'massif':
        run += [shutil.which('valgrind'), '--tool=massif', '--time-unit=ms', '--threshold=0.1',
                '--vgdb=yes', f'--vgdb-prefix={work}/vgdb', '--trace-children=no',
                f'--massif-out-file={work}/massif.end']
    run += [str(args.server), '--bind', '127.0.0.1:0', '--data-dir', str(profile),
            '--web-dir', str(args.web_dir)]
    try:
        command('systemd-run', '--user', '--collect', '--quiet', '--unit=' + unit,
                '--property=MemoryAccounting=yes', '--property=Type=exec',
                '--property=StandardOutput=null', '--property=StandardError=null',
                '--working-directory=' + str(ROOT), '--', *run)
        path = profile / 'runtime.json'
        meta = until(lambda: json.loads(path.read_text()) if path.is_file() else None,
                     'no runtime metadata from matched server', 90 if args.probe == 'massif' else 15)
        address = re.fullmatch(r'127\.0\.0\.1:(\d+)', meta['address'])
        require(address, 'server is not loopback')
        pid = meta['pid']
        props = lambda key: command('systemctl', '--user', 'show', unit, '--value', '-p', key)
        require(pid == int(props('MainPID')), 'runtime PID is not measured service MainPID')
        cg = (CGROOT / props('ControlGroup').lstrip('/')).resolve()
        require(cg != CGROOT and cg.is_relative_to(CGROOT) and cg.name == unit, 'not an isolated unit')
        require(str(pid) in (cg/'cgroup.procs').read_text().split(), 'server not in isolated unit')
        if args.probe != 'massif':
            require((PROC/str(pid)/'exe').samefile(args.server), 'process is not the selected server')
        api = Api(int(address[1]), token)
        require(api('/health')['status'] == 'ok', 'release server unhealthy')
        yield pid, cg, profile, api
    finally:
        # Do not delete the profile while its process tree still owns files.
        state = subprocess.run(['systemctl','--user','show',unit,'--value','-p','LoadState'],
                               capture_output=True, text=True, timeout=10)
        if state.stdout.strip() not in ('not-found',''):
            command('systemctl','--user','stop',unit)


def proc_memory(pid):
    path = PROC / str(pid)
    labels = {'VmRSS':'rss', 'RssAnon':'rss_anon', 'RssFile':'rss_file',
              'RssShmem':'rss_shmem', 'VmHWM':'rss_hwm', 'Pss':'pss', 'Rss':'smaps_rss',
              'Pss_Anon':'pss_anon', 'Pss_File':'pss_file', 'Pss_Shmem':'pss_shmem'}
    fields = {}
    for source in ('status', 'smaps_rollup'):
        for line in (path/source).read_text().splitlines():
            key, _, rest = line.partition(':')
            if key in labels:
                fields[labels[key]+'_bytes'] = int(rest.split()[0])*1024
            elif key == 'Threads':
                fields['os_threads'] = int(rest)
    return fields


def mapping_rss(pid):
    totals = Counter()
    group = None
    executable = os.readlink(PROC/str(pid)/'exe')
    for line in (PROC/str(pid)/'smaps').read_text().splitlines():
        if re.match(r'^[0-9a-f]+-',line):
            fields = line.split(None,5)
            name = fields[-1] if len(fields)==6 else ''
            if name=='[heap]':
                group = 'brk_heap'
            elif name.startswith('[stack'):
                group = 'named_stack'
            elif 'junban.sqlite3' in name:
                group = 'sqlite_file_mapping'
            elif name == executable:
                perms = fields[1]
                group = ('server_image_executable' if 'x' in perms else
                         'server_image_writable' if 'w' in perms else 'server_image_readonly')
            elif name.startswith('/'):
                group = 'other_file_mapping'
            else:
                group = 'anonymous_or_special'
        elif line.startswith('Rss:') and group:
            totals[group] += int(line.split()[1])*1024
    return dict(totals)


def socket_census(pid, port):
    proc = PROC/str(pid)
    inodes = set()
    total = 0
    for fd in (proc/'fd').iterdir():
        try:
            target = os.readlink(fd)
        except FileNotFoundError:
            continue
        total += 1
        if m := re.fullmatch(r'socket:\[(\d+)\]', target):
            inodes.add(m[1])
    states = Counter()
    for table in ('tcp', 'tcp6'):
        path = proc/'net'/table
        if not path.is_file():
            continue
        for row in path.read_text().splitlines()[1:]:
            r = row.split()
            if r[9] in inodes and int(r[1].split(':')[1],16) == port:
                states[r[3]] += 1
    return {'fd_count':total,'socket_inodes':len(inodes),'listener_tcp_states_hex':dict(states),
            'established':states['01']}


def stack_bucket(trace):
    if re.search(r'sqlite3pcache|pcache1|sqlite3pager|sqlite3btree',trace):
        return 'sqlite_pager_btree_stack'
    if 'sqlite3' in trace:
        return 'other_sqlite_stack'
    if re.search(r'::sse::|::reminder_wake::|::broadcast::',trace):
        return 'stream_or_broadcast_stack'
    if re.search(r'::plugin_runtime|::plugin_host|::diagnostics::',trace):
        return 'plugin_or_diagnostics_stack'
    if 'tokio::runtime::task' in trace:
        return 'other_tokio_task_stack'
    return 'other_or_unresolved'


def massif(work, pid):
    # Detailed live stack tree, not a high-water or historical allocation trace.
    path = work/'snapshot.massif'
    path.unlink(missing_ok=True)
    # vgdb derives its FIFO suffix from the environment. Use the same empty
    # identity environment as the transient service; locate the tool before it.
    command('/usr/bin/env', '-i', 'HOME='+str(work), 'PATH='+os.defpath, 'LANG=C.UTF-8',
            shutil.which('vgdb'), f'--vgdb-prefix={work}/vgdb', f'--pid={pid}',
            '--cmd-time-out=8', 'detailed_snapshot', str(path))
    lines = path.read_text().splitlines()
    header = dict(line.split('=',1) for line in lines if line.startswith('mem_') and '=' in line)
    heap = int(header['mem_heap_B'])
    totals = Counter()
    tree = []  # pending (indent, trace, bytes not accounted for by a child)
    for line in lines:
        m = re.match(r'^( *)n\d+: (\d+)\s+(.*)',line)
        if not m:
            continue
        indent, size, frame = len(m[1]), int(m[2]), m[3].lower()
        while tree and tree[-1][0] >= indent:
            _, trace, remainder = tree.pop()
            totals[stack_bucket(trace)] += remainder
        prefix = ''
        if tree:
            tree[-1][2] -= size
            prefix = tree[-1][1]
        tree.append([indent,prefix+' '+frame,size])
    for _, trace, remainder in tree:
        totals[stack_bucket(trace)] += remainder
    require(all(v >= 0 for v in totals.values()) and sum(totals.values()) == heap,
            'incomplete Massif allocation tree')
    return {'live_heap_bytes':heap,'overhead_bytes':int(header['mem_heap_extra_B']),
            'stack_attributed_bytes':dict(totals)}


def snapshot(pid, cg, profile, port):
    pids = set()
    for procs in cg.rglob('cgroup.procs'):
        try:
            pids.update(map(int,procs.read_text().split()))
        except FileNotFoundError:
            continue
    require(pid in pids and os.getpid() not in pids, 'server unit isolation changed')
    children = []
    for child in sorted(pids-{pid}):
        try:
            sidecar = (PROC/str(child)/'exe').resolve(strict=True).name == 'junban-plugin-host'
            children.append({'pid':child,'role':'plugin_host' if sidecar else 'other', **proc_memory(child)})
        except PermissionError:
            children.append({'pid':child,'role':'memory_census_denied'})
        except (FileNotFoundError, ProcessLookupError):
            children.append({'pid':child,'role':'exited_during_snapshot'})
    stat = dict(line.split() for line in (cg/'memory.stat').read_text().splitlines())
    selected = ('anon','file','shmem','file_mapped','file_dirty','file_writeback',
                'kernel','kernel_stack','pagetables','sock','slab','active_file','inactive_file')
    disk = {}
    for name in ('junban.sqlite3','junban.sqlite3-wal','junban.sqlite3-shm'):
        try:
            disk[name] = (profile/name).stat().st_size
        except FileNotFoundError:
            disk[name] = 0
    return {'server':proc_memory(pid),'service_current_bytes':int((cg/'memory.current').read_text()),
            'service_peak_bytes':int((cg/'memory.peak').read_text()),
            'service_memory_stat_bytes':{k:int(stat[k]) for k in selected if k in stat},
            'server_mapping_rss_bytes':mapping_rss(pid),'server_sockets':socket_census(pid,port),
            'other_unit_processes':children,
            'sqlite_file_sizes_not_cache_bytes':disk}


def measures(snapshot):
    return {**{k:v for k,v in snapshot['server'].items() if k.endswith('_bytes')},
            **{k:snapshot[k] for k in ('service_current_bytes','service_peak_bytes')}}


def diff(end, start):
    return {k:v-start[k] for k,v in end.items() if k in start}


def sample(args, omit, work, arm):
    samples = arm['samples']
    with service(args,work) as (pid,cg,profile,api):
        arm['server_pid'] = pid
        t0 = time.monotonic()

        def take(stage, cycle=0, client=None):
            elapsed = time.monotonic()-t0
            row = snapshot(pid,cg,profile,api.port)
            row.update(stage=stage,cycle=cycle,seconds_from_start=round(elapsed,4),browser=client)
            if args.probe == 'massif':
                row['instrumented_heap'] = massif(work,pid)
            if samples:
                row['change_from_previous_bytes'] = diff(measures(row),measures(samples[-1]))
            samples.append(row)
            return row

        take('fresh_after_health')
        task, date, zone = seed(api)
        arm['fixture'] = {'tasks':49,'today':date,'time_zone':zone}
        seeded = take('seed_only')
        settled = []
        with browser_driver() as browser:
            for cycle in (1,2):
                take('list_detail',cycle,browser('list_detail',origin=api.origin,access=api.token,task=task))
                if omit != 'sse_reconnect':
                    take('sse_reconnect',cycle,browser('sse_reconnect'))
                if omit != 'plugin':
                    install_enable(api)
                    take('plugin_active',cycle,browser('plugin'))
                    api('/plugins/pomodoro/disable',method='POST')
                    api('/plugins/pomodoro',method='DELETE')
                    take('plugin_removed',cycle,browser('census'))
                if omit != 'backup':
                    take('backup_downloaded',cycle,browser('backup'))
                if omit != 'crud':
                    retries = batch(api,date)
                    take('crud_complete',cycle,browser('census'))['retryable_storage_503s'] = retries
                detached = browser('detach')
                end = time.monotonic()
                take('detached_immediate',cycle,detached)
                for delay, label in ((1,'detached_1s'),(SETTLE_SECONDS,'detached_settled')):
                    time.sleep(max(0,end+delay-time.monotonic()))
                    last = take(label,cycle)
                    last['seconds_from_detach'] = round(last['seconds_from_start']-(end-t0),4)
                require(last['server_sockets']['established'] == 0, 'clients still attached at settled sample')
                settled.append(measures(last))
        arm['cycle1_settled_minus_seed_bytes'] = diff(settled[0],measures(seeded))
        arm['cycle2_settled_minus_cycle1_bytes'] = diff(settled[1],settled[0])


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--server',type=Path,required=True)
    ap.add_argument('--web-dir',type=Path,required=True)
    ap.add_argument('--revision',required=True,help='attested source SHA of all three built artifacts')
    ap.add_argument('--omit',choices=['plugin','sse_reconnect','backup','crud'],default='plugin')
    ap.add_argument('--control-first',action='store_true',help='reverse arm order to check order effects')
    ap.add_argument('--probe',choices=['release','massif','arena-one'],default='release')
    ap.add_argument('--output',type=Path,required=True,help='new file; partial evidence retained on failure')
    args = ap.parse_args()
    if not re.fullmatch(r'[0-9a-f]{40}',args.revision):
        ap.error('expected full source revision')
    args.server, args.web_dir = args.server.resolve(), args.web_dir.resolve()
    result = {'protocol':'w2-065-v1','complete':False,'revision_as_attested':args.revision,'probe':args.probe,
              'phase1_contract':'not measured','kernel':platform.release(),'machine':platform.machine(),
              'libc':platform.libc_ver(),'logical_cpus':os.cpu_count(),'cycles_per_pid':2,
              'browser':'Chromium desktop 1440x900 light, new disposable contexts, same-origin routing (HTTP cache disabled)',
              'seed':'ScreenQA 49-task API recipe, server-relative dates; new generated IDs per arm',
              'batch':'6 workers; 30 x 5 reads then 30 x create, complete, uncomplete, delete',
              'allocator':'default, sanitized service environment' if args.probe=='release' else args.probe,
              'limitations':['SSE open count is client-observed; TCP states count exact server FDs only.',
                'Task lifetime and SQLite cache-used gauges are not exported in the production build.',
                'Each stage is a point sample; HWM and service peak are cumulative. File sizes are not cache occupancy.',
                'One logical trigger per pair, not necessarily one request: plugin includes install, grants, enable, action, disable and uninstall.',
                'Two small cycles can falsify a proposed plateau, not establish a universal leak bound.'], 'arms':[]}
    with args.output.open('x') as out:
        try:
            require(sys.platform=='linux' and (CGROOT/'cgroup.controllers').is_file(), 'Linux cgroup v2 required')
            fs_type = command('stat','-f','-c','%T',str(ROOT))
            require(fs_type not in ('tmpfs','ramfs'),'disk-backed checkout required')
            result['profile_filesystem'] = fs_type
            result['artifacts'] = artifacts(args.server,args.web_dir)
            require(shutil.which('node'), 'installed Node/Playwright required')
            if args.probe == 'massif':
                require(shutil.which('vgdb') and shutil.which('valgrind'),'Valgrind Massif and vgdb required for attribution')
            with tempfile.TemporaryDirectory(dir=ROOT,prefix='.retention-') as tmp:
                for omit in ((args.omit,None) if args.control_first else (None,args.omit)):
                    arm = {'omitted_trigger':omit,'samples':[]}
                    result['arms'].append(arm)
                    work = Path(tmp)/('full' if omit is None else 'control')
                    work.mkdir(mode=0o700)
                    sample(args,omit,work,arm)
            full, control = (reversed(result['arms']) if args.control_first else result['arms'])
            require(full['fixture']==control['fixture'], 'seed civil day or zone changed across runs')
            result['full_minus_control_bytes'] = {k:diff(full[k],control[k]) for k in
                ('cycle1_settled_minus_seed_bytes','cycle2_settled_minus_cycle1_bytes')}
            result['complete'] = True
        except Exception as error:
            # No exception payload, browser error, URL with fragment, or request body in evidence.
            result['failure'] = str(error) if isinstance(error, DiagnosticError) else type(error).__name__
        finally:
            json.dump(result,out,indent=2)
            out.write('\n')
    if not result['complete']:
        print('Incomplete diagnostic: '+result['failure'],file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

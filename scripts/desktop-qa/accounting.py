"""Linux procfs inventory. A child subreaper exclusively launches the product."""
import re
import statistics
import time
from pathlib import Path

PROC = Path('/proc')
TARGET = 250_000_000


def descendants(root, parents):
    found = set()
    frontier = {root}
    while frontier:
        frontier = {pid for pid, parent in parents.items() if parent in frontier} - found
        found.update(frontier)
    return found


def process_table():
    # comm can contain spaces and parentheses; starttime protects against PID reuse.
    table = {}
    for entry in PROC.iterdir():
        if entry.name.isdecimal():
            try:
                text = (entry / 'stat').read_text()
            except (FileNotFoundError, ProcessLookupError):
                continue
            prefix, rest = text.rsplit(')', 1)
            fields = rest.split()
            if fields[0] != 'Z':
                table[int(entry.name)] = (int(fields[1]), int(fields[19]), prefix.split('(', 1)[1])
    return table


def inventory(root):
    table = process_table()
    return {pid: table[pid] for pid in sorted(descendants(root, {pid: v[0] for pid, v in table.items()}))}


def pss_bytes(text):
    match = re.search(r'^Pss:\s+(\d+) kB$', text, re.MULTILINE)
    if not match:
        raise ValueError('missing smaps_rollup Pss (not substituting RSS)')
    return int(match[1]) * 1024


def snapshot(root, owner):
    for _ in range(5):
        started = time.monotonic_ns()
        before = inventory(root)
        rows = []
        try:
            for pid, (ppid, ticks, comm) in before.items():
                path = PROC / str(pid)
                exe = (path / 'exe').readlink().name
                rollup = (path / 'smaps_rollup').read_text()
                components = {k: int(v) * 1024 for k, v in re.findall(
                    r'^Pss_(Anon|File|Shmem):\s+(\d+) kB$', rollup, re.MULTILINE)}
                swap = re.search(r'^SwapPss:\s+(\d+) kB$', rollup, re.MULTILINE)
                rows.append(dict(pid=pid, ppid=ppid, start_ticks=ticks, comm=comm, executable=exe,
                                 pss_bytes=pss_bytes(rollup), pss_components_bytes=components,
                                 swap_pss_bytes=int(swap[1]) * 1024 if swap else None))
        except (ProcessLookupError, FileNotFoundError):
            continue
        if before != inventory(root):
            continue
        names = {row['executable'] for row in rows}
        if owner not in before or not {'WebKitWebProcess', 'WebKitNetworkProcess'} <= names:
            raise ValueError(f'incomplete webview tree: {sorted(names)}')
        meminfo = {k: int(v) * 1024 for k, v in re.findall(
            r'^(MemAvailable|SwapFree):\s+(\d+) kB$', (PROC / 'meminfo').read_text(), re.MULTILINE)}
        return dict(start_ns=started, end_ns=time.monotonic_ns(), processes=rows,
                    host_bytes=meminfo, bytes=sum(r['pss_bytes'] for r in rows))
    raise RuntimeError('unstable process inventory; refusing a partial sum')


def summarize(samples):
    if len(samples) != 5:
        raise ValueError('five independent complete process launches required')

    def aggregate(values):
        return dict(min=min(values), median=statistics.median(values), max=max(values))

    def stages(runs):
        return {name: aggregate([run['stages_ns'][name] for run in runs]) for name in runs[0]['stages_ns']}

    settled = aggregate([s['settled']['bytes'] for s in samples])
    return dict(settled_bytes=settled, render_bytes=aggregate([s['render']['bytes'] for s in samples]),
                launch_to_observed_render_ns=aggregate([s['render_ns'] for s in samples]),
                cold_stages_ns=stages(samples), warm_stages_ns=stages([s['warm'] for s in samples]),
                warm_render_bytes=aggregate([s['warm']['render']['bytes'] for s in samples]),
                target_bytes=TARGET, at_or_below_target=settled['median'] <= TARGET)

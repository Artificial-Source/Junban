"""Observe an otherwise untouched desktop tree. Never sample system-wide CPU usage."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import time


def stat(path):
    # /proc/PID/stat comm may itself contain ')' and whitespace.
    fields = (path / 'stat').read_text().rsplit(')', 1)[1].split()
    return int(fields[19]), int(fields[11]) + int(fields[12])  # starttime, utime + stime


def counters(rows):
    cpu, switches, wakeups = {}, {}, {}
    knob = Path('/proc/sys/kernel/sched_schedstats')
    # Some kernels keep the fields visible but stop incrementing them. Never
    # mistake disabled scheduler accounting for a product with zero wakeups.
    schedstats = not knob.exists() or knob.read_text().strip() == '1'
    for process in rows:
        path = Path('/proc', str(process['pid']))
        born, ticks = stat(path)
        if born != process['start_ticks']:
            raise RuntimeError('product PID reused during idle checkpoint')
        cpu[process['pid'], born] = ticks  # process-wide, includes CPU used by exited threads
        for task in (path / 'task').iterdir():
            try:
                born, _ = stat(task)
                status = (task / 'status').read_text()
                sched = (task / 'sched').read_text() if schedstats else ''
                if stat(task)[0] != born:
                    continue
            except (ProcessLookupError, FileNotFoundError):
                continue  # Thread retired during the observation; report endpoint coverage.
            tid = int(task.name), born
            switches[tid] = int(re.search(r'^voluntary_ctxt_switches:\s*(\d+)$', status, re.M)[1])
            wake = re.search(r'^(?:se\.statistics\.)?nr_wakeups\s*:\s*(\d+)$', sched, re.M)
            if wake:
                wakeups[tid] = int(wake[1])
    return cpu, switches, wakeups


def delta(before, after):
    # Only compare identical pid/starttime. Do not subtract a retired task's
    # counters from its replacement's or treat missing kernel counters as zero.
    return sum(after[k] - before[k] for k in before.keys() & after.keys())


def perf_start(threads, seconds):
    if not shutil.which('perf'):
        return None
    # sched_wakeup runs in the *waker's* context; -p product would count
    # outgoing wakeups. Filter wakee TIDs in-kernel, retaining no event trace.
    filt = ' || '.join(f'pid == {tid}' for tid, _ in sorted(threads))
    return subprocess.Popen(['perf', 'stat', '-a', '-e', 'sched:sched_wakeup', '--filter', filt,
                             '-x', ';', '--no-big-num', '--timeout', str(seconds * 1000)],
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True,
                            env={**os.environ, 'LC_ALL': 'C'})


def idle(guard, pid, settled, seconds, snapshot):
    a, t, w = counters(settled['processes'])
    perf = perf_start(t, seconds)
    start = time.monotonic_ns()
    try:
        time.sleep(seconds)  # No AT-SPI, HTTP or other driver interactions during idle.
        end = time.monotonic_ns()
        final = snapshot(guard, pid)
        b, u, x = counters(final['processes'])
    finally:
        if perf is not None:
            try:
                _, text = perf.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                perf.kill()
                _, text = perf.communicate()
    perf_count, note = None, 'perf not installed'
    if perf is not None:
        match = re.search(r'^\s*(\d+);[^;]*;sched:sched_wakeup;', text, re.M)
        if perf.returncode == 0 and match and t.keys() == u.keys():
            perf_count, note = int(match[1]), 'tracepoint count for initial product TIDs'
        else:
            note = ('thread inventory changed' if t.keys() != u.keys() else
                    f'perf exit {perf.returncode}, no usable count: ' + ' '.join(text.splitlines()[:3])[:250])
    return dict(elapsed_s=(end - start) / 1e9, cpu_ms=1000 * delta(a, b) / os.sysconf('SC_CLK_TCK'),
                voluntary_switches=delta(t, u), proc_wakeups=delta(w, x) if w.keys() == t.keys() and x.keys() == u.keys() else None,
                perf_wakeups=perf_count, perf_note=note,
                processes_started=len(b.keys() - a.keys()), processes_exited=len(a.keys() - b.keys()),
                threads_started=len(u.keys() - t.keys()), threads_exited=len(t.keys() - u.keys()),
                pss_drift_bytes=final['bytes'] - settled['bytes'], final=final)

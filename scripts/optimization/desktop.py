#!/usr/bin/env python3
"""Measure installed releases in one disposable X11 session (not a physical-seat RAM gate).

Use junban-heavy and a private TMPDIR. Pass --arm FULL_SHA DEB BUILD_RECEIPT once
(baseline) or twice (A/B). --persona points to one stopped personas.py output containing
manifest.json and profile/. Each launch gets an independent copy, empty WebKit
state and retained OS page cache. Default: five samples/arm, 600s idle each.
--quick: one sample/arm and two seconds idle, never evidence.
"""
import argparse
import contextlib
import json
import os
from pathlib import Path
import statistics
import sys
import tempfile

from desktop_env import digest, install, scratch, verified_deb, x11


def persona(directory):
    manifest = json.loads((directory / 'manifest.json').read_bytes())
    root = directory / 'profile'
    actual = {}
    for path in root.rglob('*'):
        if path.is_symlink():
            raise ValueError('persona contains a symlink')
        if path.is_file():
            actual[str(path.relative_to(root))] = digest(path)
    if 'junban.sqlite3' not in actual or actual != manifest['files']:
        raise ValueError('persona file set or digest differs from the published manifest')
    return {k: manifest[k] for k in ('persona', 'as_of', 'seed', 'pending', 'completed', 'projects', 'tags')} | {
        'manifest_sha256': digest(directory / 'manifest.json'), 'sqlite_bytes': (root / 'junban.sqlite3').stat().st_size}


def sequence(labels, count):
    for pair in range(1, count + 1):
        for arm in labels if pair % 2 else reversed(labels):
            yield pair, arm


def summarize(report):
    metrics = ['launch_ms', 'settled_pss_bytes', 'tray_show_ms', 'capture_open_ms', 'cpu_ms',
               'voluntary_switches', 'proc_wakeups', 'perf_wakeups', 'pss_drift_bytes']
    labels = list(report['artifacts'])
    series = {label: [] for label in labels}
    for sample in report['samples']:
        series[sample['arm']].append({**sample, **sample['idle'], 'settled_pss_bytes': sample['settled']['bytes']})
    columns = labels + (['B−A (paired)'] if len(labels) == 2 else [])
    result = [report['classification'] + '\n', '| Metric | ' + ' | '.join(columns) + ' |', '|---|' + '---:|' * len(columns)]
    for metric in metrics:
        values = [[s[metric] for s in series[k]] for k in labels]
        if len(values) == 2:
            values.append([b-a if a is not None and b is not None else None for a, b in zip(*values, strict=True)])
        cells = []
        for group in values:
            cells.append('unavailable' if None in group else
                         f'{statistics.median(group):,.2f} [{min(group):,.2f}, {max(group):,.2f}]')
        result.append('| ' + metric + ' | ' + ' | '.join(cells) + ' |')
    return '\n'.join(result) + '\n\nMedian [min, max]. CPU/switch/wakeup deltas cover surviving endpoint identities only.\n'


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--arm', nargs=3, action='append', required=True, metavar=('REVISION', 'DEB', 'BUILD_RECEIPT'))
    p.add_argument('--persona', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True, help='new private result directory for desktop.json, desktop.md and driver.log')
    p.add_argument('--samples', type=int, help='samples per arm (default 5; fewer than 5 are not evidence)')
    p.add_argument('--quick', action='store_true')
    args = p.parse_args()
    count = args.samples if args.samples is not None else (1 if args.quick else 5)
    if len(args.arm) > 2 or count <= 0:
        p.error('supply one or two arms and at least one sample each')
    if os.environ.get('JUNBAN_QA_HOME'):
        p.error('run outside the graphical session: this command creates its own private Xvfb')
    root = args.persona.resolve(strict=True)
    info = persona(root)
    arms = [(rev, *verified_deb(rev, deb, receipt)) for rev, deb, receipt in args.arm]
    dest = args.output.resolve()
    if dest.is_relative_to(root):
        p.error('output would modify the immutable persona')
    os.umask(0o077)
    dest.mkdir(mode=0o700, parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(dir=scratch()) as tmp, contextlib.ExitStack() as stack:
        variants = {label: dict(revision=rev, artifact=str(deb), sha256=expected, binary=str(stack.enter_context(install(deb))))
                    for label, (rev, deb, expected) in zip('AB', arms)}
        config = dict(variants=variants, persona=str(root), info=info, dest=str(dest), quick=args.quick,
                      count=count, command=sys.argv)
        path = Path(tmp) / 'session.json'
        path.write_text(json.dumps(config))
        with (dest / 'driver.log').open('x') as log:
            code = x11([Path(__file__).with_name('desktop_session.py').resolve(), path], stdout=log, stderr=log)
    if code:
        print(f'Private session failed ({code}); see {dest}/driver.log', file=sys.stderr)
        return code
    report = json.loads((dest / 'desktop.json').read_bytes())
    table = summarize(report)
    report['complete'] = True  # Includes successful teardown of the entire private X11 session.
    (dest / 'desktop.json').write_text(json.dumps(report, separators=(',', ':')) + '\n')
    (dest / 'desktop.md').write_text(table)
    print(table)
    return 0


if __name__ == '__main__':
    sys.exit(main())

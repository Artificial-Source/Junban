#!/usr/bin/env python3
"""Run the six current performance gates with an exact checkout's release artifacts.

Run inside junban-heavy; set TMPDIR to private scratch, and put the private
Openbox launcher on PATH if needed. The named checkout must own dist/ and
its optimized target/release/; supply the matching installer from that build.
A quick run executes the real drivers but cannot accept a revision. Desktop
results apply only to the private X11 display, never a physical GPU seat.
"""
import argparse
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys

from desktop_env import QA, digest, exact_revision, install, require_native, scratch, verified_deb, x11

SCRIPTS = QA.parent
HOSTED = 'bench-hosted-server.py'
AUTOMATION = 'check-phase5-automation-budget.py'
SAMPLES = dict(phase1=5, scale=3, temporal=5, phase4=3)
# On d5537aa these two drivers hard-code /tmp and the checkout containing the
# driver. The pinned backport also records cgroup charges after a Phase 1
# miss, and passes --allow-writes only to a junban-mcp whose --help offers it,
# which d5537aa's does not; it changes no workload, checkpoint or threshold.
PATH_BACKPORT = {
    HOSTED: ('2e39691703f4668251a4f73083abfcec4a55d315818e789138b82566d40aa85c',
             '212117376cb3566ac83b39bcc0e93afe8c960b908ef6c43840d3c016ad3c2048'),
    AUTOMATION: ('83596d5f5b17a08e7cbb9fb9d8c7d0f4f2ce81e4ba06c764a77cb598df449576',
                 'ae2eece8deb55c578375c45254bc0f7002e67ba529bc07b406f1e05837e82641'),
}


def driver(repo, name):
    original, runner = repo / 'scripts' / name, SCRIPTS / name
    pair = digest(original), digest(runner)
    if pair[0] == pair[1]:
        return original
    if pair != PATH_BACKPORT[name]:
        raise ValueError(f'{name}: target workload differs from runner; use a matching driver')
    return runner


def hosted_result(name, doc, revision, quick):
    if (doc['host']['git_commit'] != revision or doc['protocol']['authoritative'] is not (not quick)
            or (not quick and doc['host']['git_dirty'] is not False)):
        raise ValueError('mismatched revision, dirty source or unexpected protocol mode')
    summary = doc['summary']
    passed = summary['budget_passed'] is True
    if name == 'automation':
        if not quick and doc['accepted'] is not True:
            passed = False
        return dict(passed=passed, summary=summary)
    samples = doc['samples']
    if doc['protocol']['mode'] != name or len(samples) != (1 if quick else SAMPLES[name]):
        raise ValueError('wrong protocol mode or sample count')
    if name == 'phase4':
        warm = [s['post_restore']['warm']['cgroup_current_bytes'] for s in samples]
        peak = [max(s['idle']['cgroup_peak_bytes'], s['post_restore']['warm']['cgroup_peak_bytes'],
                    *(s[op][field] for op in ('export_json', 'backup', 'restore')
                      for field in ('cgroup_peak_bytes', 'cgroup_absolute_peak_bytes'))) for s in samples]
    else:
        warm = [s['warm']['cgroup_current_bytes'] for s in samples]
        peak = [s['warm']['cgroup_peak_bytes'] for s in samples]
    return dict(passed=passed and max(warm) <= 24 * 2**20 and max(peak) <= 32 * 2**20,
                warm_median_bytes=statistics.median(warm), warm_max_bytes=max(warm), peak_max_bytes=max(peak),
                failing_budgets=[k for k, v in summary.get('budget_checks', {}).items() if v['passed'] is not True])


def run(args):
    repo = args.repo.resolve(strict=True)
    if subprocess.check_output(['git', '-C', repo, 'rev-parse', 'HEAD'], text=True).strip() != args.revision:
        raise ValueError('checkout HEAD does not match --revision')
    if not args.quick and subprocess.check_output(['git', '-C', repo, 'status', '--porcelain']):
        raise ValueError('authoritative gates require a clean checkout')
    if any(os.environ.get(k) for k in ('JUNBAN_ACCESS_TOKEN', 'JUNBAN_CREDENTIAL_FILE', 'JUNBAN_SERVER', 'JUNBAN_DATA_DIR')):
        raise ValueError('remove inherited Junban credentials, owner and data directory')
    scratch()
    deb, expected = verified_deb(args.revision, args.deb, args.build_receipt)
    if not (repo / 'dist/index.html').is_file():
        raise ValueError('production dist/index.html required')
    dest = args.output.resolve()
    if dest.is_relative_to(repo):
        raise ValueError('use a new output directory outside the artifact checkout')
    os.umask(0o077)
    dest.mkdir(mode=0o700, parents=True, exist_ok=False)
    report = dict(revision=args.revision, evidence='not-evidence (quick)' if args.quick else 'frozen protocols; desktop Xvfb only',
                  command=sys.argv, gates={})
    for name in [*SAMPLES, 'automation', 'desktop']:
        raw = dest / f'{name}.json'
        try:
            with (dest / f'{name}.log').open('x') as log:
                if name == 'desktop':
                    # Keep the existing five-launch seed/add/settle protocol, not the persona workload.
                    with install(deb) as binary:
                        cmd = [QA / 'linux.py', 'calibrate' if args.quick else 'measure', '--binary', binary,
                               '--artifact', deb, '--revision', args.revision, '--output', raw]
                        rc = x11(cmd, stdout=log, stderr=log)
                    doc = json.loads(raw.read_bytes())
                    samples = doc['runs']
                    if (doc['artifact']['revision'] != args.revision or doc['artifact']['deb_sha256'] != expected
                            or len(samples) != (1 if args.quick else 5)):
                        raise ValueError('wrong package identity or missing desktop launches')
                    for sample in samples:
                        require_native(sample['render'])
                        require_native(sample['settled'])
                    pss = statistics.median([s['settled']['bytes'] for s in samples])
                    result = dict(passed=doc['verdict'] == 'passed' and pss <= 250_000_000,
                                  settled_median_bytes=pss, target_bytes=250_000_000, deb_sha256=doc['artifact']['deb_sha256'],
                                  display='private Xvfb stand-in; no physical-seat verdict')
                else:
                    script = driver(repo, AUTOMATION if name == 'automation' else HOSTED)
                    cmd = [sys.executable, '-B', script, '--repo-root', repo, '--output', raw]
                    if name != 'automation':
                        cmd += ['--mode', name]
                    if args.quick:
                        cmd += ['--quick']
                    rc = subprocess.run(cmd, cwd=repo, stdout=subprocess.DEVNULL, stderr=log).returncode
                    result = hosted_result(name, json.loads(raw.read_bytes()), args.revision, args.quick)
            result.update(passed=result['passed'] and rc == 0, exit_code=rc)
        except (ValueError, KeyError, OSError, subprocess.SubprocessError) as exc:
            result = dict(passed=False, error=str(exc))
        if raw.exists():
            result.update(raw=raw.name, sha256=digest(raw))
        report['gates'][name] = result
        print(f"{name}: {'PASS' if result['passed'] else 'FAIL'} ({report['evidence']})", flush=True)
        (dest / 'summary.json').write_text(json.dumps(report, indent=2) + '\n')
    report['passed'] = all(g['passed'] for g in report['gates'].values())
    (dest / 'summary.json').write_text(json.dumps(report, indent=2) + '\n')
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--revision', type=exact_revision, required=True)
    parser.add_argument('--deb', type=Path, required=True)
    parser.add_argument('--build-receipt', type=Path, required=True, help="builder's candidate-inputs.json with source and sha256.installer")
    parser.add_argument('--output', type=Path, required=True, help='new private results directory')
    parser.add_argument('--quick', action='store_true', help='minimal real workloads, never evidence')
    sys.exit(run(parser.parse_args()))

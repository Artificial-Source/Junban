"""Cargo target metadata and the optional warm-dependency, cold-leaf timing observation."""
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import time


def run(*args):
    return subprocess.check_output(args, text=True)


META = ['cargo', 'metadata', '--locked', '--offline', '--format-version', '1', '--no-deps']


def crate_map(wrapper=()):
    root = Path.cwd()
    metadata = json.loads(run(*wrapper, *META))
    crates = {}
    for p in metadata['packages']:
        deps = [{'name': d['name'], 'kind': d['kind'] or 'normal', 'optional': d['optional'],
                 'target': d['target']} for d in p['dependencies'] if d.get('path')]
        crates[p['name']] = dict(root=str(Path(p['manifest_path']).parent.relative_to(root)),
            description=p['description'], features=p['features'], dependencies=deps,
            targets=[dict(name=t['name'], kind=t['kind'], path=str(Path(t['src_path']).relative_to(root)),
                          required_features=t.get('required-features', [])) for t in p['targets']])
    for name, p in crates.items():
        p['dependents'] = sorted(n for n, other in crates.items() if any(d['name'] == name for d in other['dependencies']))
    return dict(sorted(crates.items()))


def main(dest):
    env = {key: os.environ[key] for key in (
        'CARGO_BUILD_JOBS', 'RUST_TEST_THREADS', 'CARGO_INCREMENTAL', 'RUSTC_WRAPPER',
        'CARGO_PROFILE_DEV_DEBUG', 'CARGO_PROFILE_TEST_DEBUG', 'JUNBAN_HEAVY_MEM', 'RUSTFLAGS',
    ) if key in os.environ}
    # A never-before-used target, not a cache purge. Retain it on disk. The
    # compiler wrapper is disabled for warmup AND measurement, so a global
    # hit for an unchanged leaf cannot masquerade as a compile improvement.
    target = tempfile.mkdtemp(prefix='target-', dir=dest.parent)
    os.environ['CARGO_TARGET_DIR'] = target
    crates = crate_map()

    common = ['--offline', '--locked', '-p', 'junban-app', '--lib']
    warm = ['cargo', 'build', *common]
    compile_cmd = ['cargo', 'rustc', *common, '--message-format=json', '--', '--cfg', 'junban_audit_shape_timing']
    prepare = ['cargo', 'test', *common, '--no-run']
    test_cmd = ['cargo', 'test', *common, 'service::tests::service_keeps_repository_commit_subscription_alive_across_clones', '--', '--exact']
    # Warm normal dependencies in the same profile; the cfg differentiates the
    # measured leaf fingerprint without touching product source or its flags.
    run(*warm)
    start = time.monotonic_ns()
    messages = run(*compile_cmd)
    compile_ns = time.monotonic_ns() - start
    built = [m['target']['name'] for line in messages.splitlines() if
             (m := json.loads(line))['reason'] == 'compiler-artifact' and not m['fresh']]
    if built != ['junban_app']:
        raise RuntimeError(f'expected exactly the leaf to compile, got {built!r}')
    run(*prepare)
    start = time.monotonic_ns()
    tests = run(*test_cmd)
    test_ns = time.monotonic_ns() - start
    result = next((line for line in tests.splitlines() if line.startswith('test result: ok. 1 passed; 0 failed;')), None)
    if not result:
        raise RuntimeError('probe must execute exactly one passing test: ' + tests)
    record = dict(head=run('git', 'rev-parse', 'HEAD').strip(), platform=platform.platform(),
                  cpu=next((s.partition(':')[2].strip() for s in Path('/proc/cpuinfo').read_text().splitlines() if s.startswith('model name')), None) if Path('/proc/cpuinfo').is_file() else platform.processor(),
                  cargo=run('cargo', '-V').strip(), rustc=run('rustc', '-vV').strip(),
                  env=env, target=target, metadata=META, commands=[warm, compile_cmd, prepare, test_cmd],
                  compile_ns=compile_ns, compiled=built, test_ns=test_ns, result=result, crates=crates)
    dest.write_text(json.dumps(record, indent=2, sort_keys=True) + '\n')


if __name__ == '__main__':
    main(Path(sys.argv[1]))

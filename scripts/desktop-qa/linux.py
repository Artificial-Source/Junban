"""Measure only installed .deb product code, from outside the checkout, with the sandbox intact."""
import argparse
import contextlib
import hashlib
import json
import os
import platform
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import accounting
import access as ui
import stages
import tray
import xwindows

HERE = Path(__file__).resolve().parent
SEED = 'Baseline apricot'
WORK = 'Measured persimmon'
SETTLE = 10


def require(value, message):
    if not value:
        raise RuntimeError(message)
    return value


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest() if hasattr(hashlib, 'file_digest') else hashlib.sha256(f.read()).hexdigest()


def installed(args):
    # Enforce an installed package, not an unpacked download, cargo target, or different build.
    binary = args.binary.resolve(strict=True)
    require(binary.parent.name == 'bin' and binary.parent.parent.name == 'usr', 'expected installed usr/bin executable')
    prefix = binary.parents[2]
    admindir = '--admindir=' + str(prefix / 'var/lib/dpkg')
    name = ui.out('dpkg-deb', '-f', str(args.artifact), 'Package')
    version = ui.out('dpkg-deb', '-f', str(args.artifact), 'Version')
    require(ui.out('dpkg-query', admindir, '-W', '-f=${Status} ${Version}', name) == 'install ok installed ' + version,
            'package not installed at reported version')
    expected_path = '/usr/bin/' + binary.name
    require(expected_path in ui.out('dpkg-query', admindir, '-L', name).splitlines(), 'executable is not owned by package')
    # Compare release payload bytes including renderer, not just package/version labels.
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(['dpkg-deb', '-x', args.artifact, tmp], check=True)
        files = [p for p in Path(tmp).rglob('*') if p.is_file() and not p.is_symlink()]
        for p in files:
            require(digest(p) == digest(prefix / p.relative_to(tmp)), 'installed payload mismatch: ' + str(p.relative_to(tmp)))
    return dict(deb_sha256=digest(args.artifact), binary_sha256=digest(binary), binary=str(binary),
                package=name, version=version, verified_payload_files=len(files), revision=args.revision)


@contextlib.contextmanager
def launch(binary, args=(), profile=None):
    env = os.environ.copy()
    if env.get('JUNBAN_QA_COMPOSITOR_RUNTIME'):
        import seat
        seat.powered_monitor()
    if profile is not None:
        env.update(XDG_DATA_HOME=str(profile / 'data'), XDG_CACHE_HOME=str(profile / 'cache'),
                   XDG_STATE_HOME=str(profile / 'state'))
    with tempfile.TemporaryDirectory() as cwd:
        r, w = os.pipe()
        try:
            guard = subprocess.Popen([sys.executable, HERE / 'supervise.py', str(w), binary, *args], cwd=cwd,
                                     env=env, pass_fds=(w,), start_new_session=True)
        finally:
            os.close(w)
        try:
            with os.fdopen(r) as source:
                receipt = json.load(source)
            yield guard, receipt
        except Exception:
            # Diagnose the boundary before killing the process. Names are from a
            # disposable synthetic session only; never dump editable values or URLs.
            if guard.poll() is None and not os.environ.get('JUNBAN_QA_COMPOSITOR_RUNTIME'):
                if os.environ.get('DISPLAY'):
                    print('private display on failure:', ui.out('xwininfo', '-root', '-tree')[-5000:], file=sys.stderr)
                with contextlib.suppress(ui.GLib.Error):  # A replaced window may already be defunct.
                    labels = [(n.get_role_name(), n.get_name()[:120]) for n in ui.walk()
                              if n.get_role_name() in ('frame', 'document web', 'heading', 'button', 'push button', 'entry', 'alert')
                              and n.get_name() and not re.search(r'[a-fA-F0-9]{32,}', n.get_name())]
                    print('private accessibility controls:', labels[:70], file=sys.stderr)
            raise
        finally:
            # Quit is tested separately, never inferred from harness cleanup.
            if guard.poll() is None:
                for pid in accounting.inventory(guard.pid):
                    try:
                        os.kill(pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                try:
                    guard.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    os.killpg(guard.pid, signal.SIGKILL)
                    guard.wait(timeout=5)


def runtime(data, pid=None):
    try:
        item = json.loads((data / 'junban/runtime.json').read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None
    return item if pid is None or item['pid'] == pid else None


def quit_app(guard):
    ui.until('registered tray menu', tray.menu)
    tray.menu('Quit Junban')
    require(guard.wait(timeout=15) == 0, 'Quit returned nonzero')


def startup(display, receipt, data):
    """Stamp the owner's runtime record, the mapped main frame and the first seeded row as each happens."""
    pid = receipt['pid']
    label = 'Complete task: ' + SEED
    seat_mode = display is not ui
    windows = None if seat_mode else xwindows.Windows()

    def frame():
        if windows:
            return windows.find(pid, 'Junban')
        window = display.main_window(pid)
        # The physical seat fixes the viewport once, before the row can be observed in it.
        return display.fixed_viewport(window) if window else None

    try:
        values, stamps, backed_up = stages.observe(
            receipt['spawn_ns'], dict(owner_record=lambda: runtime(data, pid), frame_mapped=frame),
            listen=ui.announced('first_row', label, display.row_visible if seat_mode else ui.on_screen),
            backstop=dict(first_row=lambda: display.visible_row(SEED)))
    finally:
        if windows:
            windows.close()
    window = values['frame_mapped']
    return (window if seat_mode else str(window)), dict(stages_ns=stamps, backstop=backed_up)


def measure(args, report):
    display = ui
    if os.environ.get('JUNBAN_QA_COMPOSITOR_RUNTIME'):
        import seat as display
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        seed = root / 'seed'
        with launch(args.binary, ['--hidden'] if args.seed_cli else [], profile=seed) as (guard, receipt):
            if args.seed_cli:
                ui.until('private seed owner', lambda: runtime(seed / 'data', receipt['pid']))
                for title in (SEED, WORK):
                    subprocess.run([args.seed_cli, '--data-dir', seed / 'data/junban', 'task', 'add', title,
                                    '--due-date', time.strftime('%Y-%m-%d')], stdout=subprocess.DEVNULL,
                                   check=True, timeout=10)
            else:
                ui.until('seed main', lambda: display.main_window(receipt['pid']))
                ui.task(SEED)
            quit_app(guard)
        report['protocol'] = dict(dataset=[SEED], workload=f'inline Add {WORK}; read committed row in Today',
                                  cache='same stopped SQLite seed; empty private WebKit, XDG cache and state each cold run; '
                                        'each warm run relaunches the cold run\'s closed profile (SQLite, WebKit data, cache and state); OS page cache retained',
                                  checkpoints='owner runtime record, mapped main frame and first visible completed-row control for seed, '
                                              'each stamped when it happens from spawn; then fixed settle after added row (cold runs only)',
                                  stamping='owner record and frame: native probes every 2 ms (file read, X11 client list); '
                                           'row: AT-SPI children-changed and showing events, checked on the announced control, '
                                           'with a 250 ms walk as backstop only after the other two stages hold',
                                  settle_seconds=SETTLE, attribution='exclusive child subreaper; all live descendants including adopted helpers; retries unstable PID/starttime inventory',
                                  units='smaps_rollup Pss kB × 1024; bytes', capture='never requested; no capture window permitted')
        if args.seed_cli:
            report['protocol'].update(dataset=[SEED, WORK], workload='read-only workspace with two CLI-seeded tasks',
                                      checkpoints='observe seeded row, wait ten seconds, observe second row',
                                      seed_cli_sha256=digest(args.seed_cli))
        samples = report['runs'] = []
        for number in range(1, 2 if args.mode == 'calibrate' else 6):
            profile = root / str(number)
            shutil.copytree(seed / 'data/junban', profile / 'data/junban')
            with launch(args.binary, profile=profile) as (guard, receipt):
                seen, record = startup(display, receipt, profile / 'data')
                stamps = record['stages_ns']
                stamp = receipt['spawn_ns'] + stamps['first_row']
                sample = dict(number=number, **receipt, observed_render_ns=stamp, render_ns=stamps['first_row'], **record)
                samples.append(sample)
                sample['render'] = accounting.snapshot(guard.pid, receipt['pid'])
                if args.mode == 'calibrate' or number == 1:
                    import mapping
                    sample['post_render_maps'] = mapping.at_settled(sample['render'])
                sample['main_geometry'] = display.geometry(seen)
                require(runtime(profile / 'data', receipt['pid']), 'visible data does not belong to this launch')
                if args.seed_cli:
                    time.sleep(max(0, SETTLE - (time.monotonic_ns() - stamp) / 1e9))
                else:
                    ui.task(WORK)
                    sample['input_ack_ns'] = time.monotonic_ns()
                    time.sleep(SETTLE)
                ui.until('settled task visible', lambda: display.visible_row(WORK))
                require(not display.capture_exists(receipt['pid']), 'capture unexpectedly exists')
                if os.environ.get('JUNBAN_QA_COMPOSITOR_RUNTIME'):
                    require(display.geometry(display.main_window(receipt['pid'])) == sample['main_geometry'],
                            'physical viewport changed before settlement')
                sample['settled'] = accounting.snapshot(guard.pid, receipt['pid'])
                if args.mode == 'calibrate' or number == 1:
                    import mapping
                    sample['post_checkpoint_maps'] = mapping.at_settled(sample['settled'])
                print(f"sample {number}: render {sample['render']['bytes']} settled {sample['settled']['bytes']} bytes; "
                      f"owner {stamps['owner_record']/1e6:.1f} frame {stamps['frame_mapped']/1e6:.1f} "
                      f"row {stamps['first_row']/1e6:.1f} ms", flush=True)
                quit_app(guard)
            # A daily launch reopens a profile that already has WebKit caches and state.
            with launch(args.binary, profile=profile) as (guard, receipt):
                _, record = startup(display, receipt, profile / 'data')
                stamps = record['stages_ns']
                sample['warm'] = dict(**receipt, **record, render=accounting.snapshot(guard.pid, receipt['pid']))
                print(f"sample {number} warm: owner {stamps['owner_record']/1e6:.1f} "
                      f"frame {stamps['frame_mapped']/1e6:.1f} row {stamps['first_row']/1e6:.1f} ms", flush=True)
                quit_app(guard)
            shutil.rmtree(profile)
        if args.mode == 'measure':
            report['summary'] = accounting.summarize(samples)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['measure', 'calibrate', 'lifecycle', 'weak-placement', 'wayland'])
    parser.add_argument('--binary', type=Path, required=True)
    parser.add_argument('--artifact', type=Path, required=True)
    parser.add_argument('--revision', required=True, help='full source commit used to build the deb')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--seed-cli', type=Path, help='seed private tasks before launching the measured workspace (required on physical seat)')
    parser.add_argument('--diagnostic-no-compositing', action='store_true',
                        help='diagnostic-only comparison; not a production setting')
    args = parser.parse_args()
    args.artifact = args.artifact.resolve(strict=True)
    args.binary = args.binary.resolve(strict=True)
    if args.seed_cli:
        args.seed_cli = args.seed_cli.resolve(strict=True)
        require(not any(os.environ.get(k) for k in ('JUNBAN_CREDENTIAL_FILE', 'JUNBAN_SERVER', 'JUNBAN_DATA_DIR')),
                'refusing inherited CLI authority or data directory')
    require(re.fullmatch('[0-9a-f]{40}', args.revision), 'expected exact source SHA')
    require(os.environ.get('JUNBAN_QA_HOME') == str(Path.home()) and (Path.home() / 'tray-ready').is_file(),
            'use the private seat-session.sh or x11-session.sh wrapper')
    require(not any(k.startswith(('WEBKIT_DISABLE_', 'WEBKIT_INSPECTOR', 'WEBKIT_FORCE_SANDBOX')) for k in os.environ),
            'refusing altered WebKit sandbox, acceleration, or inspector settings')
    seat_mode = bool(os.environ.get('JUNBAN_QA_COMPOSITOR_RUNTIME'))
    require(not seat_mode or args.mode in ('calibrate', 'measure'), 'real seat supports targeted measurement only')
    require(not seat_mode or args.seed_cli, 'physical seat requires --seed-cli; never send keyboard input')
    if args.diagnostic_no_compositing:
        require(args.mode in ('measure', 'calibrate'), 'compositing contrast only applies to memory probes')
        os.environ['WEBKIT_DISABLE_COMPOSITING_MODE'] = '1'
    report = dict(schema=1, mode=args.mode, platform='x86_64-unknown-linux-gnu', verdict='failed',
                  environment=dict(kernel=platform.release(), os=platform.freedesktop_os_release().get('PRETTY_NAME'),
                                   webkit=ui.out('dpkg-query', '-W', '-f=${Version}', 'libwebkit2gtk-4.1-0'),
                                   display_server='native Wayland' if seat_mode else ui.out('dpkg-query', '-W', '-f=${Version}', 'xvfb'),
                                   window_manager='Hyprland' if seat_mode else ui.out('openbox', '--version').splitlines()[0],
                                   graphics_environment={k: os.environ[k] for k in ('__GLX_VENDOR_LIBRARY_NAME', 'LIBGL_ALWAYS_SOFTWARE', 'GDK_SCALE', 'GDK_DPI_SCALE') if k in os.environ},
                                   cpu=platform.machine(), viewport='1440x1000x24 @96dpi; GDK_SCALE=1',
                                   compositor='private Xvfb + Openbox, no compositing manager',
                                   load_average_at_start=os.getloadavg(), display_class='stand-in (X11 CI desktop)',
                                   tray='private StatusNotifierWatcher client of actual installed menu'))
    report['environment']['requested_webkit_disable_compositing_mode'] = args.diagnostic_no_compositing
    if args.diagnostic_no_compositing:
        report['mode'] = 'diagnostic'
    if seat_mode:
        import seat
        report['environment'].update(compositor=seat.compositor('version').splitlines()[0],
                                     viewport='native scale; see per-launch geometry', display_class='real Wayland/GPU seat')
    try:
        report['artifact'] = installed(args)
        if args.mode in ('measure', 'calibrate'):
            measure(args, report)
        elif args.mode == 'wayland':
            import wayland
            wayland.run(args, report)
        else:
            import lifecycle
            lifecycle.run(args, report)
        report['verdict'] = 'over-budget' if report.get('summary', {}).get('at_or_below_target') is False else 'passed'
    except Exception as exc:
        report['error'] = f'{type(exc).__name__}: {exc}'
        raise
    finally:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2) + '\n')
    return 2 if report['verdict'] == 'over-budget' else 0


if __name__ == '__main__':
    sys.exit(main())

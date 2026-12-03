"""Separate Wayland compositor probe: no X11 fallback, private profile, actual installed renderer."""
import os
import subprocess
from pathlib import Path

import access as ui
import tray
from linux import launch, quit_app, require, runtime


def action(name, role='push button'):
    frame = ui.observe('Junban', role='frame', onscreen=False)
    control = ui.observe(name, role=role, onscreen=False, root=frame)
    require(control.do_action(0), 'Junban accessibility action rejected: ' + name)


def run(args, report):
    # x11-session.sh supplied an isolated bus and HOME. Do not connect to the
    # seat's Wayland socket or X server, and do not claim an actual GNOME login.
    env = os.environ
    env.pop('DISPLAY', None)
    env.update(XDG_SESSION_TYPE='wayland', XDG_CURRENT_DESKTOP='GNOME', GDK_BACKEND='wayland',
               WAYLAND_DISPLAY='junban-qa-wayland')
    socket = Path(env['XDG_RUNTIME_DIR'], env['WAYLAND_DISPLAY'])
    report['environment'].update(compositor=ui.out('gnome-shell', '--version') + ' headless virtual monitor; no Xwayland',
                                 display_class='stand-in (isolated compositor, not a logged-in GNOME seat)')
    with subprocess.Popen(['gnome-shell', '--wayland', '--headless', '--no-x11', '--virtual-monitor=1440x1000',
                           '--wayland-display=' + env['WAYLAND_DISPLAY']], cwd=Path.home()) as shell:
        try:
            def ready():
                if shell.poll() is not None:
                    raise RuntimeError(f'private GNOME compositor exited {shell.returncode}')
                return socket.is_socket()
            ui.until('private Wayland socket', ready, timeout=12)
            e = report['observations'] = {}
            with launch(args.binary, args=['--hidden']) as (guard, receipt):
                ui.until('hidden Wayland owner', lambda: runtime(Path(env['XDG_DATA_HOME']), receipt['pid']))
                subprocess.run([args.binary, '--quick-capture'], cwd=Path.home(), check=True, timeout=8)
                ui.observe('Task', role='entry', onscreen=False)
                e['wayland_command_capture'] = dict(classification='real', main_previously_unopened=True,
                                                    detail='native Wayland only; installed --quick-capture produced accessible Task entry')
                # Activate installed controls, never inject DOM/commands.
                tray.menu('Show Junban')
                action('Settings', role='link')
                action('Keyboard')
                ui.observe('Global shortcuts are unavailable on Wayland.', prefix=True, onscreen=False)
                disabled = ui.observe('Record shortcut', role='push button', onscreen=False)
                require(not disabled.get_state_set().contains(ui.Atspi.StateType.ENABLED), 'global recording enabled on Wayland')
                e['wayland_fallback'] = dict(classification='real', virtual_monitor=True, native_wayland_only=True,
                                             registered_hotkey_unavailable=True, command_opened_capture_before_main=True)
                quit_app(guard)
        finally:
            shell.terminate()
            try:
                shell.wait(timeout=5)
            except subprocess.TimeoutExpired:
                shell.kill()

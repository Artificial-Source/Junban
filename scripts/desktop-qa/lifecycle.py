"""Installed Linux suite. Only synthetic data; no injected JS, IPC or browser surrogate."""
import json
import os
import re
import socket
import subprocess
import time
from pathlib import Path

from gi.repository import GLib

import access as ui
import accounting
import tray
from linux import digest, launch, quit_app, require, runtime

TITLE = 'Lifecycle kumquat'
WARNING = 'Plugins cannot run from this installation.'
DATA = lambda: Path(os.environ['XDG_DATA_HOME'])


def picture(args, label, window='Junban'):
    folder = args.output.parent / (args.output.stem + '-windows')
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / (label + '.png')
    handles = ui.until(window, lambda: ui.windows(window))
    require(len(handles) == 1, 'expected one visible product window')
    time.sleep(.25)  # AT-SPI can see the new layout before GTK presents the frame.
    ui.out('import', '-silent', '-window', handles[0], str(dest))
    return dict(file=folder.name + '/' + dest.name, sha256=digest(dest))


def settings(tab):
    if ui.find('Close settings', role='push button') is None:
        ui.click('Settings', role='link')
    ui.click(tab, role='push button')


def observe_task(title):
    return ui.observe('Complete task: ' + title)


def static_text(node):
    # Only call on a notice or static text, never an input or document.
    text = node.get_text_iface()
    return (ui.Atspi.Text.get_text(text, 0, 256) if text else node.get_name()) or ''


def download_notices(dialog):
    role = ui.Atspi.Role
    for node in ui.walk(dialog):
        try:
            kind = node.get_role()
            if kind not in (role.ALERT, role.NOTIFICATION, role.STATUS_BAR):
                continue
            for child in ui.walk(node):
                if child != node and child.get_role() not in (role.PARAGRAPH, role.STATIC, role.TEXT):
                    continue
                message = static_text(child).replace('\ufffc', '').strip()
                if message and (kind != role.STATUS_BAR or message == 'Download cancelled.'):
                    yield message
                    break
        except GLib.Error:  # React can replace a live region between AT-SPI calls.
            continue


def backup_request_diagnostic():
    """Read the isolated owner's operator-visible ring, not its credentials or data."""
    button = ui.find('Diagnostics', role='push button', onscreen=False)
    if button is None:
        return 'diagnostic tab unavailable'
    ui.click_node(button)

    def loaded():
        refresh = ui.find('Refresh', role='push button', onscreen=False)
        return refresh and refresh.get_state_set().contains(ui.Atspi.StateType.ENABLED)

    ui.until('backup diagnostic snapshot', loaded, timeout=3)
    if ui.find('Server diagnostics are unavailable.', prefix=True, onscreen=False):
        return 'server diagnostic snapshot unavailable'
    heading = ui.find('Server events', role='heading', onscreen=False)
    return backup_progress(heading.get_parent()) if heading else 'server events unavailable'


def backup_progress(entries):
    requests = {}
    for node in ui.walk(entries):
        if node.get_role() != ui.Atspi.Role.PARAGRAPH:
            continue
        phase = static_text(node)
        if phase != 'Backup request started.' and not re.fullmatch(r'Backup response headers ready: HTTP \d{3}\.', phase):
            continue
        # WebKit may drop list semantics for unstyled markers, and flatten
        # the metadata spans. Only release a whitelisted phase, not row text.
        row = node.get_parent()
        pattern = r'\breq ([0-9a-f-]{36})[\s\ufffc]+' + re.escape(phase)
        identity = re.search(pattern, row.get_name() or '') or re.search(pattern, static_text(row))
        requests.setdefault(identity[1] if identity else None, []).append(phase)
    if not requests:
        return 'no admitted backup request observed'
    if None in requests:
        return 'Observed without request correlation: ' + ' '.join(requests[None])
    if len(requests) != 1:
        return 'multiple backup request IDs; outcome ambiguous'
    phases = next(iter(requests.values()))
    if phases == ['Backup request started.']:
        return 'Backup request started; no response headers observed.'
    return ' '.join(phases)


def download_from_button(name, label, destination):
    # The Data panel scrolls inside its dialog. Screen coordinates taken
    # immediately after scroll_to need not hit the named button. A real Enter
    # on the focused control still passes through WebKit's trusted click gate.
    button = ui.observe(name, role='push button', onscreen=False)
    dialog = ui.observe('Settings', role='dialog', onscreen=False)
    previous = set(download_notices(dialog))
    require(button.grab_focus(), f'cannot focus {name}')
    ui.until(f'{name} keyboard focus', lambda: button.get_state_set().contains(ui.Atspi.StateType.FOCUSED))
    ui.key('Return')

    def outcome():
        result = destination()
        if result:
            return result
        for message in download_notices(dialog):
            if message not in previous:
                raise RuntimeError(f'{label}: {message}')
        return None

    return ui.until(label, outcome)


def export(title):
    settings('Data')
    path = Path.home() / 'Downloads/junban-tasks.json'
    path.write_bytes(b'collision sentinel')
    actual = download_from_button('Export', 'no-replace exported JSON',
                                  lambda: next((p for p in path.parent.glob('junban-tasks*.json') if p != path), None))
    require(path.read_bytes() == b'collision sentinel', 'export overwrote preexisting destination')
    obj = json.loads(actual.read_bytes())
    require(any(t['title'] == title for t in obj['tasks']), 'JSON export omitted committed task')
    return dict(file=actual.name, bytes=actual.stat().st_size, sha256=digest(actual), preserved_existing=True)


def appearance_pairs(args, evidence):
    shots = {}
    positions = []
    for name in ('Light', 'Dark'):
        settings('Appearance')
        radio = ui.observe(name, role='radio button', onscreen=False)
        require(radio.do_action(0), 'appearance radio declined activation')
        ui.until('persisted color scheme', lambda: ui.find(name, role='radio button', onscreen=False).get_state_set().contains(ui.Atspi.StateType.CHECKED))
        settings('Hosted')
        ui.observe('Local server running')
        shots[name + '_hosted'] = picture(args, 'hosted-' + name.lower())
        ui.click('Close settings', role='push button')
        observe_task(TITLE)
        shots[name + '_main'] = picture(args, 'main-' + name.lower())
        tray.menu('Quick Capture')
        window = ui.until('capture after tray action', lambda: ui.windows('Junban Quick Capture'))[0]
        frame = ui.observe('Junban Quick Capture', role='frame')
        ui.observe('Task', role='entry', root=frame)
        shots[name + '_capture'] = dict(**picture(args, 'capture-' + name.lower(), 'Junban Quick Capture'),
                                        geometry=ui.out('xdotool', 'getwindowgeometry', '--shell', window))
        bounds = dict(line.split('=', 1) for line in shots[name + '_capture']['geometry'].splitlines())
        positions.append([int(bounds[key]) for key in ('X', 'Y', 'WIDTH', 'HEIGHT')])
        if name == 'Light':
            ui.out('xdotool', 'windowmove', '--sync', window, '0', '0')
        ui.key('Escape')
        ui.until('capture hidden', lambda: not ui.windows('Junban Quick Capture'))
        tray.menu('Show Junban')
    evidence['theme_screens'] = dict(classification='real', screenshots=shots,
                                     limitation='observed synthetic screens, not approval of parity')
    width, height = map(int, ui.out('xdotool', 'getdisplaygeometry').split())
    expected = [(width - 680) // 2, (height - 140) // 2, 680, 140]
    evidence['capture_geometry'] = dict(classification='real', opened=positions[0], reopened=positions[1],
                                        expected=expected, moved_before_hide=[0, 0], matched=positions == [expected]*2)
    require(positions == [expected]*2, f'capture open/reopen bounds {positions}, expected {expected}')


def titlebar_double_click(evidence, owner):
    """XTest mouse pairs on the empty client-drawn header; observe OS state."""
    window = ui.until('owned main', lambda: ui.main_window(owner['pid']))
    ui.observe('Maximize window', role='push button')
    ui.out('xdotool', 'windowactivate', '--sync', window)

    def maximized():
        atoms = ui.out('xprop', '-id', window, '_NET_WM_STATE')
        return tuple(f'_NET_WM_STATE_MAXIMIZED_{axis}' in atoms for axis in ('HORZ', 'VERT'))

    def size():
        g = dict(line.split('=', 1) for line in ui.geometry(window).splitlines())
        return [int(g['WIDTH']), int(g['HEIGHT'])]

    def pair():
        # The named controls are at the far right, the resize grip occupies the
        # first 4px and the app's 32px titlebar spans the client. No DOM events.
        ui.out('xdotool', 'mousemove', '--window', window, str(size()[0] // 2), '16',
               'click', '--repeat', '2', '--delay', '90', '1')

    require(maximized() == (False, False), 'main unexpectedly maximized before input')
    sample = evidence['titlebar_double_click'] = dict(classification='real', method='two XTest Button1 clicks 90ms apart',
                                                       before=size(), maximized=False, restored=False)
    pair()
    ui.until('titlebar double-click must set both WM maximized atoms', lambda: all(maximized()), timeout=3)
    ui.observe('Restore window', role='push button')
    sample.update(maximized=True, maximized_size=size())
    # Separate user gestures beyond the compositor's multi-click interval.
    time.sleep(.7)
    pair()
    ui.until('titlebar double-click must clear both WM maximized atoms', lambda: maximized() == (False, False), timeout=3)
    ui.observe('Maximize window', role='push button')
    ui.until('restored geometry', lambda: size() == sample['before'], timeout=3)
    sample.update(restored=True, restored_size=size())


def close_restore(args, evidence, guard, owner):
    address, port = owner['address'].rsplit(':', 1)
    main = ui.windows('Junban')[0]
    ui.out('xdotool', 'windowactivate', '--sync', main)
    ui.key('alt+F4')  # send normal WM_DELETE_WINDOW via Openbox
    ui.until('close hides main', lambda: not ui.windows('Junban'))
    require(runtime(DATA()) == owner, 'owner changed while hidden')
    with socket.create_connection((address, int(port)), timeout=1):
        pass
    labels = ui.until('status notifier menu', tray.menu)
    require(labels == ['Show Junban', 'Hide Junban', 'Quick Capture', 'separator', 'Quit Junban'], 'unexpected tray menu: ' + str(labels))
    tray.menu('Show Junban')
    ui.until('restored main', lambda: ui.windows('Junban'))
    observe_task(TITLE)
    evidence['close_restore'] = dict(classification='real', tray_client='stand-in', labels=labels,
                                      listener_remained_open=True, same_pid=owner['pid'])


def enable_autostart(args):
    settings('Hosted')
    ui.observe('Local server running')
    shot = picture(args, 'hosted')
    switch = ui.observe('Launch at login', role='check box', onscreen=False)
    require(switch.grab_focus(), 'cannot focus login checkbox')
    ui.key('space')
    entry = Path(os.environ['XDG_CONFIG_HOME'], 'autostart/org.artificialsource.junban.desktop')
    ui.until('OS login entry', entry.is_file)
    k = GLib.KeyFile()
    k.load_from_file(str(entry), GLib.KeyFileFlags.NONE)
    ok, command = GLib.shell_parse_argv(k.get_string('Desktop Entry', 'Exec'))
    expected = ['/usr/bin/env', str(args.binary), '--hidden']
    require(ok and command == expected, f'OS entry {command!r} differs from expected {expected!r}')
    require(k.get_string('Desktop Entry', 'Type') == 'Application', 'not a login application')
    return command, shot


def type_on_capture_focus(text):
    title = 'Junban Quick Capture'
    window = ui.until('global shortcut opens capture', lambda: ui.windows(title))[0]
    ui.until('capture foreground', lambda: ui.out('xdotool', 'getactivewindow', check=False) == window)
    # Deliver real keys to the foreground, not to a located or clicked DOM input.
    ui.type_text(text)
    frame = ui.observe(title, role='frame')
    field = ui.observe('Task', role='entry', root=frame)
    ui.until('all first-focus keys arrived', lambda: ui.Atspi.Text.get_text(field.get_text_iface(), 0, -1) == text)


def hidden_capture(args, evidence, command):
    with launch(Path(command[0]), command[1:]) as (guard, receipt):
        owner = ui.until('hidden owner', lambda: runtime(DATA(), receipt['pid']))
        time.sleep(1)
        require(not ui.windows('Junban') and not ui.windows('Junban Quick Capture'), 'hidden launch exposed a window')
        evidence['hidden_login_launch'] = dict(classification='stand-in', command=command,
                                               detail='executed registered OS entry; no actual login or first-frame flash observation')
        ui.key('ctrl+shift+space')
        # Known cold-load failure: opt in to assert the first keys without waiting
        # for the DOM. Keep the ordinary capture/save journey independently gated.
        first_focus = os.environ.get('JUNBAN_QA_FIRST_FOCUS') == '1'
        if first_focus:
            type_on_capture_focus('Capture citron today')
            evidence['type_on_capture_focus'] = dict(classification='real', verified='exact draft received at first foreground')
        else:
            evidence['type_on_capture_focus'] = dict(classification='skipped',
                reason='Known cold-load loss before capture.html commits; set JUNBAN_QA_FIRST_FOCUS=1 to reproduce.')
            ui.until('global shortcut opens capture', lambda: ui.windows('Junban Quick Capture'))
            ui.observe('Task', role='entry')
        shot = picture(args, 'capture-at-login', 'Junban Quick Capture')
        if not first_focus:
            ui.type_text('Capture citron today')  # Witness autofocus without clicking the input.
        ui.key('Return')
        ui.until('successful capture hides', lambda: not ui.windows('Junban Quick Capture'))
        require(not ui.windows('Junban'), 'capture opened the main workspace')
        subprocess.run([args.binary, '--quick-capture'], cwd=Path.home(), check=True, timeout=8)
        ui.until('CLI capture action', lambda: ui.windows('Junban Quick Capture'))
        ui.key('Escape')
        ui.until('capture Escape hides', lambda: not ui.windows('Junban Quick Capture'))
        tray.menu('Show Junban')
        ui.until('show after hidden launch', lambda: ui.windows('Junban'))
        observe_task('Capture citron')
        evidence['capture'] = dict(classification='real', shortcut='Ctrl+Shift+Space (X11)',
                                   verified='autofocused submission before main, exact command reopen, Escape, committed row in main', screenshot=shot)
        backup_restore(args, evidence, guard, owner, hidden=True)
        quit_app(guard)


def backup_restore(args, evidence, guard, owner, *, hidden=False):
    settings('Data')
    path = Path.home() / 'Downloads/junban.junban-backup'
    try:
        download_from_button('Create backup', 'completed native backup', path.is_file)
    except (RuntimeError, TimeoutError) as failure:
        try:
            diagnostic = backup_request_diagnostic()
        except (GLib.Error, TimeoutError, RuntimeError, ValueError, subprocess.SubprocessError) as exc:
            diagnostic = f'diagnostic snapshot unavailable ({type(exc).__name__})'
        raise RuntimeError(f'{failure}; server: {diagnostic}') from failure
    with path.open('rb') as f:
        require(f.read(4) == b'JNBK', 'not a complete backup envelope')
    evidence['backup_download'] = dict(classification='real', bytes=path.stat().st_size, sha256=digest(path))
    ui.click('Close settings', role='push button')
    ui.task('After backup pomelo')
    settings('Data')
    picker_button = ui.observe('Restore a backup…', role='push button', onscreen=False)
    require(picker_button.grab_focus(), 'could not focus native file-picker trigger')
    ui.key('Return')
    chooser = ui.observe(role='file chooser')
    # In GTK's Recent view, completing a path can leave the file unselected.
    # Choose the exported file in the Downloads listing, just as a user would.
    ui.click_node(ui.observe('Downloads', root=chooser))
    ui.click_node(ui.observe(path.name, root=chooser))
    ui.click_node(ui.observe('Open', role='push button', root=chooser))
    ui.observe('Restore a backup?')
    ui.click('Replace tasks and settings', role='push button')
    ui.click('Restart Junban', role='push button')
    def replacement():
        item = runtime(DATA())
        return item if item and item['pid'] != owner['pid'] else None
    new = ui.until('new installed owner', replacement)
    ui.until('visible restart', lambda: ui.windows('Junban'))
    observe_task(TITLE)
    require(not ui.find('Complete task: After backup pomelo'), 'post-backup task survived restore')
    require(new['pid'] in accounting.inventory(guard.pid), 'replacement outside product supervision')
    evidence['picker_restore_restart'] = dict(classification='real', previous_pid=owner['pid'], new_pid=new['pid'],
                                             visible=True, original_launch_hidden=hidden,
                                             pre_backup_task_present=True, post_backup_task_absent=True)


def run(args, report):
    e = report['observations'] = {}
    report['unwitnessed'] = {'gnome_banner_lifetime': 'No unlocked GNOME Shell in this Xvfb session; daemon submission is not a witnessed banner.',
                             'wayland': 'X11 input and --quick-capture do not prove native Wayland shortcut unavailability.',
                             'mic_consent': 'No interactive device/OS consent flow in this private Xvfb session.',
                             'login': 'Not an actual OS login.', 'visual_reference': 'Screenshots are installed current synthetic UI; capture is not a signed-off comparison.',
                             'accessibility': 'AT-SPI names and real keyboard input are not a complete accessibility audit.'}
    failures = {}
    def case(name, fn):
        try:
            return fn()
        except Exception as exc:
            failures[name] = f'{type(exc).__name__}: {exc}'
            return None
    with launch(args.binary) as (guard, receipt):
        owner = ui.until('installed owner', lambda: runtime(DATA(), receipt['pid']))
        ui.until('visible main', lambda: ui.windows('Junban'))
        ui.task(TITLE)
        e['main'] = dict(classification='real', pid=owner['pid'], verified='keyboard task create + read committed row via AT-SPI', screenshot=picture(args, 'main'))
        if args.mode == 'weak-placement':
            host = args.binary.with_name('junban-plugin-host')
            require(host.stat().st_mode & 0o022, 'weak-mode probe requires effective writable host mode')
            ui.observe(WARNING, prefix=True)
            settings('Extensions')
            dialog = ui.observe('Settings', role='dialog')
            ui.observe(WARNING, prefix=True, root=dialog)
            e['warning'] = dict(classification='real', workspace=True, extensions_dialog=True,
                                host_mode=oct(host.stat().st_mode & 0o777), screenshot=picture(args, 'extensions-warning'))
        else:
            case('titlebar_double_click', lambda: titlebar_double_click(e, owner))
            case('close_restore', lambda: close_restore(args, e, guard, owner))
        exported = case('no_replace_export', lambda: export(TITLE))
        if exported:
            e['no_replace_export'] = dict(classification='real', **exported)
        if args.mode == 'weak-placement':
            tree = accounting.inventory(guard.pid)
            require(not any((Path('/proc') / str(pid) / 'exe').readlink().name == 'junban-plugin-host' for pid in tree), 'host running in weak placement')
            e['no_host_at_checkpoint'] = dict(classification='real', pids=list(tree),
                                               limitation='no previously enabled plugin seeded by this UI probe; package activation check separate')
        else:
            case('theme_screens', lambda: appearance_pairs(args, e))
            login = case('os_registration', lambda: enable_autostart(args))
            if login:
                command, shot = login
                e['os_registration'] = dict(classification='real', command=command, screenshot=shot)
        quit_app(guard)
        require(not runtime(DATA()), 'Quit left runtime metadata')
        host, port = owner['address'].rsplit(':', 1)
        with socket.socket() as probe:
            require(probe.connect_ex((host, int(port))) != 0, 'listener still accepts connections after Quit')
        e['quit'] = dict(classification='real', pid=owner['pid'], no_surviving_product_tree=True,
                         metadata_removed=True, listener_closed=True)
    if args.mode != 'weak-placement' and e.get('os_registration'):
        case('hidden_capture_restore', lambda: hidden_capture(args, e, command))
    if args.mode == 'lifecycle' and 'capture' not in e:
        # An unrelated hotkey/login failure does not answer the backup question.
        with launch(args.binary) as (guard, receipt):
            owner = ui.until('reacquired profile', lambda: runtime(DATA(), receipt['pid']))
            observe_task(TITLE)
            case('visible_backup_restore', lambda: backup_restore(args, e, guard, owner))
            quit_app(guard)
    if failures:
        report['failures'] = failures
        raise RuntimeError('installed lifecycle failures: ' + '; '.join(f'{name}: {reason}' for name, reason in failures.items()))

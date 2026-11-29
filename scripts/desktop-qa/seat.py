"""Real Hyprland seat. No screenshot, clipboard or untargeted input path exists here."""
import json
import os
import re
import subprocess

import access as ui


def compositor(*args):
    env = {**os.environ, 'XDG_RUNTIME_DIR': os.environ['JUNBAN_QA_COMPOSITOR_RUNTIME']}
    return subprocess.check_output(['hyprctl', *args], env=env, text=True, timeout=4).strip()


def own_windows(pid):
    # Discard unrelated clients immediately; never emit their attributes.
    return [w for w in json.loads(compositor('-j', 'clients')) if w['pid'] == pid and w['mapped'] and not w['hidden']]


def main_window(pid):
    for w in own_windows(pid):
        if w['title'] == 'Junban' and not w['xwayland']:
            return w
    return None


def geometry(window):
    monitor = next(m for m in json.loads(compositor('-j', 'monitors')) if m['id'] == window['monitor'])
    return dict(client_pixels_logical=window['size'], screen_pixels=[monitor['width'], monitor['height']],
                output_scale=monitor['scale'], native_wayland=True)


def visible_row(title):
    found = ui.find('Complete task: ' + title, onscreen=False)
    if not found or not found.get_state_set().contains(ui.Atspi.StateType.SHOWING):
        return None
    return found


def add(pid, title):
    # Target the address even if focus changes during the test. Missing targets
    # fail closed in send_key_state; wtype/virtual-keyboard broadcasts are unsafe.
    window = ui.until('mapped native Junban window', lambda: main_window(pid))
    address = window['address']
    if not re.fullmatch('0x[0-9a-fA-F]+', address):
        raise ValueError('invalid compositor window selector')
    entry = ui.observe(role='entry', onscreen=False)
    entry.grab_focus()
    # WebKitGTK exposes an entry but not the EditableText interface here.
    # Send real down/up pairs only to the confirmed window; never to the seat.
    calls = []
    for ch in [*title, '\n']:
        key = {' ': 'space', '\n': 'Return'}.get(ch, ch.lower())
        if not re.fullmatch('[a-z]|space|Return', key):
            raise ValueError('unsupported synthetic workload character')
        mod = 'SHIFT' if ch.isupper() else ''
        for state in ('down', 'up'):
            calls.append(f'hl.dispatch(hl.dsp.send_key_state({{mods="{mod}",key="{key}",state="{state}",window="address:{address}"}}))')
    if not any(w['address'] == address for w in own_windows(pid)):
        raise RuntimeError('owned window disappeared; not sending input')
    if compositor('eval', ';'.join(calls)) != 'ok':
        raise RuntimeError('window-targeted input rejected')
    return ui.until('visible committed row: ' + title, lambda: visible_row(title))


def capture_exists(pid):
    return any(w['title'] == 'Junban Quick Capture' for w in own_windows(pid))

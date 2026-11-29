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


def fixed_viewport(window):
    """Size only our mapped client, never the focused window or compositor configuration."""
    monitor = os.environ.get('JUNBAN_QA_MONITOR')
    if monitor is None:
        return window
    address, pid = window['address'], int(window['pid'])
    if not re.fullmatch(r'0x[0-9a-fA-F]+', address) or not re.fullmatch(r'[0-9]+', monitor):
        raise ValueError('invalid owned window or monitor selector')
    sel = f'"address:{address}"'
    compositor('eval', f'local w=hl.get_window({sel}); assert(w and w.pid=={pid}); '
               f'hl.dispatch(hl.dsp.window.move({{window={sel},monitor={monitor},follow=false}})); '
               f'hl.dispatch(hl.dsp.window.float({{window={sel},action="on"}})); '
               f'hl.dispatch(hl.dsp.window.resize({{window={sel},x=1200,y=800,relative=false}}))')
    return ui.until('owned 1200x800 window on requested monitor', lambda: next(
        (w for w in own_windows(pid) if w['address'] == address and w['monitor'] == int(monitor)
         and w['size'] == [1200, 800] and w['floating']), None))


def geometry(window):
    monitor = next(m for m in json.loads(compositor('-j', 'monitors')) if m['id'] == window['monitor'])
    return dict(client_pixels_logical=window['size'], screen_pixels=[monitor['width'], monitor['height']],
                output_scale=monitor['scale'], native_wayland=True)


def visible_row(title):
    found = ui.find('Complete task: ' + title, onscreen=False)
    if not found or not found.get_state_set().contains(ui.Atspi.StateType.SHOWING):
        return None
    return found


def capture_exists(pid):
    return any(w['title'] == 'Junban Quick Capture' for w in own_windows(pid))

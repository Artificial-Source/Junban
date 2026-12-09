"""Draws the same live plugin surfaces in Chrome and in the native preview, then drives both.

Run inside private-x.sh. One release server owns a fresh profile; both shells talk to it.
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import uuid
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener

W = Path('/home/xn3/.cache/junban-work/plugin-surface-spike')
S = Path('/home/xn3/.cache/junban-overnight/FablePluginSurface')
sys.path.insert(0, str(W / 'scripts/optimization'))
sys.path.insert(0, str(W / 'scripts/desktop-qa'))
import access as ui  # noqa: E402
import personas  # noqa: E402
from gi.repository import Atspi  # noqa: E402
from PIL import Image, ImageDraw, ImageFont  # noqa: E402

BIN = W / 'target/release'
PREVIEW = BIN / 'plugin-surface-preview'
OUT = Path('/home/xn3/.cache/junban-overnight/PluginSurfaceSpike/screens')
POMODORO = '829723f49e2ec911f93d40dfcc2664ee08f495f9e710d227434f07456e0d103b'
TARGETS = [('pomodoro', 'timer', 'Start'), ('surface-gallery', 'kinds', 'Every element'), ('surface-gallery', 'form', 'Save')]
SIZES = {'desktop': (1280, 800), 'phone': (390, 844)}
RESULTS = {}
CAPTURE_SCALE = 2
os.environ.setdefault('AGENT_BROWSER_SOCKET_DIR', '/home/xn3/.cache/junban-overnight/PluginSurfaceSpike/ab')

opener = build_opener(ProxyHandler({}))
server = personas.owner(BIN, W / 'dist', Path.home() / 'profile', Path.home())


def api(method, path, body=None):
    headers = {'Authorization': 'Bearer ' + server.token}
    if method != 'GET':
        headers['Idempotency-Key'] = str(uuid.uuid4())
    if isinstance(body, bytes):
        headers['Content-Type'] = 'application/octet-stream'
    elif body is not None:
        body = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    request = Request(server.base_url + path, data=body, headers=headers, method=method)
    for attempt in range(8):
        try:
            with opener.open(request, timeout=90) as response:
                raw = response.read()
                return json.loads(raw) if raw else None
        except HTTPError as error:
            detail = error.read()[:300]
            if error.code == 429 and b'plugin_busy' in detail and attempt < 7:
                time.sleep(.3)  # The host runs one call per plugin at a time.
                request = Request(request.full_url, data=request.data, headers=request.headers, method=method)
                continue
            raise RuntimeError(f'{method} {path}: {error.code} {detail!r}') from None


def until(label, predicate, timeout=30):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = predicate()
        if value:
            return value
        time.sleep(.1)
    raise TimeoutError(label)


def activate(plugin_id):
    plugin = api('GET', f'/api/v1/plugins/{plugin_id}')
    api('PUT', f'/api/v1/plugins/{plugin_id}/grants',
        {'package_generation': plugin['package_generation'], 'permissions': plugin['requested_permissions']})
    api('POST', f'/api/v1/plugins/{plugin_id}/enable')
    until(plugin_id + ' active', lambda: api('GET', f'/api/v1/plugins/{plugin_id}')['runtime_state'] == 'active')


def install():
    api('POST', '/api/v1/plugins/registry/pomodoro/install',
        {'version': '0.1.0', 'expected_package_sha256': POMODORO, 'replace_existing': False})
    activate('pomodoro')
    package = (S / 'gallery-package/plugin.jbp').read_bytes()
    key = (S / 'gallery-package/author.pub').read_bytes()
    preview = api('POST', '/api/v1/plugins/packages/inspect', package)
    assert preview['plugin_id'] == 'surface-gallery' and preview['publisher_key_id'] == hashlib.sha256(key).hexdigest()
    api('PUT', '/api/v1/plugins/community-policy', {'enabled': True})
    api('PUT', f"/api/v1/plugins/publishers/{preview['publisher_key_id']}",
        {'public_key_base64': base64.b64encode(key).decode()})
    confirm = {f'expected_{name}': preview[name]
               for name in ('plugin_id', 'version', 'package_sha256', 'publisher_key_id', 'permission_hash')}
    confirm['expected_compatibility'] = preview['junban_compatibility']
    api('POST', f'/api/v1/plugins/packages/install?{urlencode(confirm)}', package)
    activate('surface-gallery')


def theme(mode):
    appearance = api('GET', '/api/v1/settings')['appearance']
    appearance['theme'] = mode
    api('PATCH', '/api/v1/settings', {'appearance': appearance})
    return appearance


def contribution(plugin, view, kind='view'):
    for item in api('GET', '/api/v1/plugins/contributions')['contributions']:
        if (item['plugin_id'], item['local_id'], item['kind']) == (plugin, view, kind):
            return item
    raise RuntimeError(f'no {kind} {plugin}/{view}')


def rendered(plugin, view, kind='view'):
    item = contribution(plugin, view, kind)
    fence = {key: item[key] for key in ('package_generation', 'activation_epoch', 'host_session_id')}
    return api('POST', f'/api/v1/plugins/{plugin}/surfaces/{view}/render', fence)['surface']


def echo():
    return [node['content']['val']['text'] for node in rendered('surface-gallery', 'form')['nodes']
            if node['content']['tag'] == 'text' and ' = ' in node['content']['val']['text']]


def timer_running():
    metric = next(node for node in rendered('pomodoro', 'timer')['nodes'] if node['content']['tag'] == 'metric')
    return metric['content']['val']['tone'] == 'accent'


# Chrome, driven over CDP in the private session.
chrome = None
port_file = Path.home() / 'chrome/DevToolsActivePort'


def ab(*args, text=False):
    result = subprocess.run(['agent-browser', '--session', 'ps', '--cdp', port_file.read_text().splitlines()[0], *args],
                            capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise RuntimeError(f'{args[0]}: ' + (result.stderr + result.stdout).replace(server.token, '<token>')[-600:])
    return result.stdout.strip() if text else None


def js(expression):
    raw = ab('eval', f'JSON.stringify({expression})', text=True)
    value = json.loads(raw)
    return json.loads(value) if isinstance(value, str) else value


def open_react(plugin, view, mode, size, scale=1):
    ab('set', 'viewport', *map(str, SIZES[size]), str(scale))
    ab('open', f'{server.base_url}/ext/{plugin}/{view}#access_token={server.token}')
    dark = 'true' if mode == 'dark' else 'false'
    ab('wait', '--fn', f"document.querySelector('[data-testid=declarative-surface]') !== null && "
                       f"document.documentElement.classList.contains('dark') === {dark}")
    # Closes the daily-planning nudge, as a person would, so it does not cover the surface.
    try:
        ab('wait', '--fn', "[...document.querySelectorAll('[aria-live=polite] button')].some((b) => b.textContent.trim() === 'Dismiss')")
        js("[...document.querySelectorAll('[aria-live=polite] button')].filter((b) => b.textContent.trim() === 'Dismiss').map((b) => b.click()).length")
        ab('wait', '--fn', "![...document.querySelectorAll('[aria-live=polite] button')].some((b) => b.textContent.trim() === 'Dismiss')")
    except RuntimeError:
        pass  # The nudge shows once; later visits find it already closed.
    time.sleep(.6)


def react_capture(plugin, view, mode, size):
    open_react(plugin, view, mode, size, CAPTURE_SCALE)
    image = OUT / f'web-{plugin}-{view}-{mode}-{size}.png'
    ab('screenshot', str(image))
    boxes = js("""(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null;
        const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; };
        return { host: r('[data-testid=plugin-view-host]'), status: r('[data-testid=plugin-status-bar]'),
                 surface: r('[data-testid=plugin-view-host] [data-testid=declarative-surface]'),
                 scale: devicePixelRatio, font: getComputedStyle(document.body).fontFamily }; })()""")
    if plugin != 'pomodoro':
        boxes['status'] = None  # The native preview shows only the opened plugin's own status item.
    return image, boxes


# The native preview, observed through X11 and AT-SPI.
def launch_native(plugin, view, mode, size, scale=1):
    args = [str(PREVIEW), '--data-dir', str(server.profile), '--plugin', plugin, '--view', view,
            '--size', f'{size[0]}x{size[1]}'] + (['--dark'] if mode == 'dark' else [])
    process = subprocess.Popen(args, env={**os.environ, 'SLINT_SCALE_FACTOR': str(scale)}, stdout=subprocess.DEVNULL, stderr=open(S / 'native.log', 'a'))
    xid = until('native window', lambda: ui.out('xdotool', 'search', '--onlyvisible', '--pid', str(process.pid), check=False).split())[0]
    return process, xid


def native_ready(label):
    return until(f'native {label}', lambda: ui.find(label, onscreen=False), timeout=30)


def stop(process):
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()


def compose(web, boxes, native, out, title):
    web_image = Image.open(web)
    scale = boxes['scale']
    x, y, w, h = (round(v * scale) for v in boxes['host'])
    parts = [web_image.crop((x, y, x + w, y + h))]
    if boxes['status']:
        sx, sy, sw, sh = (round(v * scale) for v in boxes['status'])
        parts.append(web_image.crop((sx, sy, sx + sw, sy + sh)))
    web_crop = Image.new('RGB', (max(p.width for p in parts), sum(p.height for p in parts)), 'white')
    top = 0
    for part in parts:
        web_crop.paste(part, (0, top))
        top += part.height
    native_image = Image.open(native).convert('RGB')
    font = ImageFont.load_default(size=16)
    gap, label = 24, 28
    canvas = Image.new('RGB', (web_crop.width + native_image.width + gap * 3,
                               max(web_crop.height, native_image.height) + label + gap * 2), '#d0d0d8')
    draw = ImageDraw.Draw(canvas)
    draw.text((gap, gap // 2), f'Web (Chrome) · {title}', fill='black', font=font)
    draw.text((web_crop.width + gap * 2, gap // 2), f'Native (Slint) · {title}', fill='black', font=font)
    canvas.paste(web_crop, (gap, gap + label))
    canvas.paste(native_image, (web_crop.width + gap * 2, gap + label))
    canvas.save(out)


def native_size(boxes):
    _, _, w, h = boxes['host']
    if boxes['status']:
        h += boxes['status'][3]
    return round(w), round(h)


def capture_all():
    for mode in ('light', 'dark'):
        appearance = theme(mode)
        RESULTS.setdefault('appearance', appearance)
        for size in SIZES:
            for plugin, view, ready in TARGETS:
                web, boxes = react_capture(plugin, view, mode, size)
                process, xid = launch_native(plugin, view, mode, native_size(boxes), CAPTURE_SCALE)
                try:
                    native_ready(ready)
                    time.sleep(.6)
                    native = OUT / f'native-{plugin}-{view}-{mode}-{size}.png'
                    subprocess.run(['import', '-window', xid, str(native)], check=True)
                finally:
                    stop(process)
                compose(web, boxes, native, OUT / f'compare-{view}-{mode}-{size}.png', f'{plugin}/{view}, {mode}, {size}')
                RESULTS.setdefault('boxes', {})[f'{view}-{mode}-{size}'] = boxes
                print('captured', view, mode, size, boxes['host'], flush=True)


ROLES_OF_INTEREST = None


def tree(app_pid):
    rows = []
    for node in ui.walk():
        try:
            if node.get_process_id() != app_pid or node.get_role_name() in ('application', 'frame', 'filler', 'panel'):
                continue
            states = node.get_state_set()
            value = None
            iface = node.get_value_iface()
            if iface is not None:
                value = [Atspi.Value.get_current_value(iface), Atspi.Value.get_minimum_value(iface), Atspi.Value.get_maximum_value(iface)]
            rows.append({'role': node.get_role_name(), 'name': node.get_name(),
                         'checked': states.contains(Atspi.StateType.CHECKED),
                         'focusable': states.contains(Atspi.StateType.FOCUSABLE),
                         'enabled': states.contains(Atspi.StateType.ENABLED),
                         'value': value})
        except Exception:  # noqa: BLE001 - a node may vanish mid-walk.
            continue
    return rows


def act(node):
    Atspi.Action.do_action(node.get_action_iface(), 0)


def focus(node):
    Atspi.Component.grab_focus(node.get_component_iface())


def interactions():
    theme('light')
    found = {}
    # Pomodoro through the accessibility bridge and the keyboard.
    process, _ = launch_native('pomodoro', 'timer', 'light', (1024, 723))
    try:
        RESULTS['tree-timer'] = (native_ready('Start'), tree(process.pid))[1]
        act(ui.find('Start', role='button', onscreen=False))
        try:
            found['start-by-accessibility-action'] = until('timer running', timer_running, 15)
        except TimeoutError:
            print('TIMER', json.dumps(rendered('pomodoro', 'timer'))[:1500], flush=True)
            print('NATIVE', (S / 'native.log').read_text()[-800:], flush=True)
            raise
        pause = until('pause enabled', lambda: (lambda n: n if n and n.get_state_set().contains(Atspi.StateType.ENABLED) else None)(ui.find('Pause', role='button', onscreen=False)))
        focus(pause)
        until('pause focused', lambda: pause.get_state_set().contains(Atspi.StateType.FOCUSED), 10)
        ui.key('space')
        found['pause-by-keyboard'] = until('timer paused', lambda: not timer_running(), 15)
    finally:
        stop(process)

    # The gallery form: typed, stepped, chosen and toggled values reach the guest exactly.
    process, _ = launch_native('surface-gallery', 'form', 'light', (1024, 723))
    try:
        native_ready('Save')
        RESULTS['tree-form'] = tree(process.pid)
        title = ui.find('Title', role='entry', onscreen=False)
        ui.click_node(title)
        ui.key('ctrl+a')
        ui.type_text('Native value')
        time.sleep(.5)
        print('TITLE', title.get_role_name(), title.get_name(), title.get_state_set().contains(Atspi.StateType.FOCUSED), flush=True)
        subprocess.run(['import', '-window', 'root', str(OUT / 'debug-title.png')], check=False)
        minutes = ui.find('Minutes', role='spin button', onscreen=False)
        ui.click_node(minutes)
        ui.key('ctrl+a')
        ui.type_text('7.9')
        ui.key('Up')
        focus(ui.find('Priority', role='combo box', onscreen=False))
        time.sleep(.2)
        ui.key('Down')
        act(ui.find('Remind me', role='check box', onscreen=False))
        time.sleep(.3)
        act(ui.find('Save', role='button', onscreen=False))
        subprocess.run(['import', '-window', 'root', str(OUT / 'debug-form.png')], check=False)
        print('ECHO', echo(), flush=True)
        found['native-echo'] = until('native echo', lambda: echo() if any('Native value' in line for line in echo()) else None, 15)
        found['native-echo-visible'] = bool(native_ready('title = "Native value" (string-value)'))
        subprocess.run(['import', '-window', ui.out('xdotool', 'search', '--onlyvisible', '--pid', str(process.pid)).split()[0],
                        str(OUT / 'native-form-after-save.png')], check=True)
    finally:
        stop(process)

    # The same edits in the browser, through the web renderer.
    open_react('surface-gallery', 'form', 'light', 'desktop')
    ab('fill', '[data-ui-node=n3] input', 'Web value')
    ab('fill', '[data-ui-node=n4] input', '7.9')
    ab('focus', '[data-ui-node=n4] input')
    ab('press', 'ArrowUp')
    ab('select', '[data-ui-node=n5] select', 'high')
    ab('check', '[data-ui-node=n6] input')
    ab('click', '[data-action-id=save]')
    found['web-echo'] = until('web echo', lambda: echo() if any('Web value' in line for line in echo()) else None, 15)
    RESULTS['web-snapshot-form'] = ab('snapshot', text=True)
    open_react('surface-gallery', 'kinds', 'light', 'desktop')
    RESULTS['web-snapshot-kinds'] = ab('snapshot', text=True)
    process, _ = launch_native('surface-gallery', 'kinds', 'light', (1024, 723))
    try:
        native_ready('Every element')
        RESULTS['tree-kinds'] = tree(process.pid)
    finally:
        stop(process)
    RESULTS['interactions'] = found
    print(json.dumps(found, indent=2), flush=True)


def limits():
    """A disabled plugin contributes nothing, so both shells show the same unavailable view."""
    theme('light')
    found = {}
    api('POST', '/api/v1/plugins/pomodoro/disable')
    until('pomodoro stopped', lambda: api('GET', '/api/v1/plugins/pomodoro')['runtime_state'] != 'active')
    process, _ = launch_native('pomodoro', 'timer', 'light', (1024, 723))
    try:
        found['native-disabled'] = bool(native_ready('This plugin view is unavailable.'))
    finally:
        stop(process)
    open_react_missing('pomodoro', 'timer')
    found['web-disabled'] = ab('snapshot', text=True).count('This plugin view is unavailable.') > 0
    api('POST', '/api/v1/plugins/pomodoro/enable')
    RESULTS['limits'] = found
    print(json.dumps(found, indent=2), flush=True)


def open_react_missing(plugin, view):
    ab('set', 'viewport', '1280', '800', '1')
    ab('open', f'{server.base_url}/ext/{plugin}/{view}#access_token={server.token}')
    ab('wait', '--text', 'This plugin view is unavailable.')


def main():
    OUT.mkdir(exist_ok=True)
    global chrome
    server.start()
    try:
        install()
        chrome = subprocess.Popen(['google-chrome', '--no-first-run', '--no-default-browser-check', '--password-store=basic',
                                   '--disable-sync', '--disable-background-networking', '--disable-gpu',
                                   '--remote-debugging-port=0',
                                   '--user-data-dir=' + str(port_file.parent), '--window-size=1400,960', 'about:blank'],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        until('chrome', port_file.exists, 20)
        steps = sys.argv[1:] or ['capture', 'interact', 'limits']
        if 'capture' in steps:
            capture_all()
        if 'interact' in steps:
            interactions()
        if 'limits' in steps:
            limits()
    finally:
        (S / 'results.json').write_text(json.dumps(RESULTS, indent=2, default=str))
        if chrome:
            chrome.terminate()
            chrome.wait(timeout=15)
        server.stop()


if __name__ == '__main__':
    main()

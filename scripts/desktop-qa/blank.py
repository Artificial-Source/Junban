"""Non-product diagnostic only: one system GTK WebKit view and a static heading, no Junban code."""
import argparse
import json
import os
import platform
import sys
import time
from pathlib import Path

import gi

gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gtk, WebKit2

from linux import SETTLE, launch, require
import access as ui
import accounting
import mapping


def view():
    window = Gtk.Window(title='WebKit floor reference')
    window.set_default_size(1200, 800)
    web = WebKit2.WebView()
    settings = web.get_settings()
    settings.set_user_agent('JunbanDesktop')
    settings.set_enable_media_stream(True)
    window.add(web)
    window.connect('destroy', Gtk.main_quit)
    web.load_html('<!doctype html><html lang="en"><title>Reference</title><h1>Reference ready</h1></html>', 'http://127.0.0.1/')
    window.show_all()
    print('Reference WebKit settings: acceleration=' + settings.get_hardware_acceleration_policy().value_nick +
          ' cache=' + web.get_context().get_cache_model().value_nick, flush=True)
    Gtk.main()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--view', action='store_true')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--diagnostic-no-compositing', action='store_true')
    args = parser.parse_args()
    require(os.environ.get('JUNBAN_QA_HOME') == str(Path.home()) and os.environ['GDK_BACKEND'] == 'x11', 'private X11 only')
    if args.view:
        return view()
    require(args.output, 'output required')
    if args.diagnostic_no_compositing:
        os.environ['WEBKIT_DISABLE_COMPOSITING_MODE'] = '1'
    with launch(Path(sys.executable), [str(Path(__file__).resolve()), '--view']) as (guard, receipt):
        window = ui.until('reference window', lambda: ui.windows('WebKit floor reference'))[0]
        ui.observe('Reference ready')
        time.sleep(SETTLE)
        shot = accounting.snapshot(guard.pid, receipt['pid'])
        doc = dict(classification='stand-in', diagnostic='system WebKit empty GTK view; Python GTK launcher, no Tauri/Junban; not an installed product or budget sample',
                   kernel=platform.release(), webkit=ui.out('dpkg-query', '-W', '-f=${Version}', 'libwebkit2gtk-4.1-0'),
                   settle_seconds=SETTLE, requested_webkit_disable_compositing_mode=args.diagnostic_no_compositing,
                   geometry=ui.geometry(window), settled=shot, post_checkpoint_maps=mapping.at_settled(shot))
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(doc, indent=2) + '\n')
        print(f"blank reference: {shot['bytes']} bytes", flush=True)
        ui.out('xdotool', 'windowactivate', '--sync', window)
        ui.key('alt+F4')
        guard.wait(timeout=10)


if __name__ == '__main__':
    main()

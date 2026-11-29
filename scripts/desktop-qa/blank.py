"""Non-product diagnostic only: one system GTK WebKit view and a static heading, no Junban code."""
import argparse
import json
import os
import platform
import sys
import time
from pathlib import Path

from linux import SETTLE, launch, require
import access as ui
import accounting
import mapping


def view():
    # Loading WebKit in the *driver* would discount its mapped libraries from the reference PSS.
    import gi
    gi.require_version('Gtk', '3.0')
    gi.require_version('WebKit2', '4.1')
    from gi.repository import Gtk, WebKit2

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
    parser.add_argument('--native-view', type=Path, help='compiled blank-view.c; excludes Python from the measured tree')
    parser.add_argument('--diagnostic-no-compositing', action='store_true')
    args = parser.parse_args()
    seat_mode = bool(os.environ.get('JUNBAN_QA_COMPOSITOR_RUNTIME'))
    require(os.environ.get('JUNBAN_QA_HOME') == str(Path.home()) and (Path.home() / 'tray-ready').is_file()
            and (seat_mode or os.environ.get('GDK_BACKEND') == 'x11'), 'private QA session only')
    if args.view:
        return view()
    require(args.output, 'output required')
    if args.diagnostic_no_compositing:
        os.environ['WEBKIT_DISABLE_COMPOSITING_MODE'] = '1'
    launcher = args.native_view.resolve(strict=True) if args.native_view else Path(sys.executable)
    command = [] if args.native_view else [str(Path(__file__).resolve()), '--view']
    with launch(launcher, command) as (guard, receipt):
        if seat_mode:
            import seat
            window = ui.until('reference Wayland window', lambda: next((w for w in seat.own_windows(receipt['pid'])
                              if not w['xwayland'] and w['title'] == 'WebKit floor reference'), None))
            geometry = seat.geometry(seat.fixed_viewport(window))
        else:
            window = ui.until('reference window', lambda: ui.windows('WebKit floor reference'))[0]
            geometry = ui.geometry(window)
        ui.observe('Reference ready', onscreen=not seat_mode)
        time.sleep(SETTLE)
        if seat_mode:
            current = next(w for w in seat.own_windows(receipt['pid']) if w['address'] == window['address'])
            require(seat.geometry(current) == geometry, 'physical reference viewport changed')
        shot = accounting.snapshot(guard.pid, receipt['pid'])
        doc = dict(classification='stand-in', diagnostic='system WebKit empty GTK view; no Tauri/Junban; not an installed product or budget sample',
                   launcher='C GTK' if args.native_view else 'Python GTK',
                   kernel=platform.release(), webkit=ui.out('dpkg-query', '-W', '-f=${Version}', 'libwebkit2gtk-4.1-0'),
                   settle_seconds=SETTLE, requested_webkit_disable_compositing_mode=args.diagnostic_no_compositing,
                   display='native Wayland' if seat_mode else 'Xvfb',
                   geometry=geometry, settled=shot, post_checkpoint_maps=mapping.at_settled(shot))
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(doc, indent=2) + '\n')
        print(f"blank reference: {shot['bytes']} bytes", flush=True)


if __name__ == '__main__':
    main()

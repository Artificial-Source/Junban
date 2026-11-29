"""A private StatusNotifierWatcher stand-in; the menu itself belongs to the installed app."""
import os
from pathlib import Path

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

WATCHER = 'org.kde.StatusNotifierWatcher'
ITEM = 'org.kde.StatusNotifierItem'
MENU = 'com.canonical.dbusmenu'
PROPS = 'org.freedesktop.DBus.Properties'


class Watcher(dbus.service.Object):
    def __init__(self, bus):
        self.items = []
        super().__init__(dbus.service.BusName(WATCHER, bus), '/StatusNotifierWatcher')

    @dbus.service.method(WATCHER, in_signature='s', out_signature='', sender_keyword='sender')
    def RegisterStatusNotifierItem(self, service, sender=None):
        item = sender + service if service.startswith('/') else service + '/StatusNotifierItem'
        if item not in self.items:
            self.items.append(item)
            self.StatusNotifierItemRegistered(item)

    @dbus.service.signal(WATCHER, signature='s')
    def StatusNotifierItemRegistered(self, item):
        pass

    @dbus.service.method(PROPS, in_signature='ss', out_signature='v')
    def Get(self, interface, prop):
        return self.GetAll(interface)[prop]

    @dbus.service.method(PROPS, in_signature='s', out_signature='a{sv}')
    def GetAll(self, interface):
        if interface != WATCHER:
            return {}
        return dict(RegisteredStatusNotifierItems=dbus.Array(self.items, signature='s'),
                    IsStatusNotifierHostRegistered=True, ProtocolVersion=dbus.Int32(0))


def menu(action=None):
    bus = dbus.SessionBus()
    props = dbus.Interface(bus.get_object(WATCHER, '/StatusNotifierWatcher'), PROPS)
    for item in reversed(props.Get(WATCHER, 'RegisteredStatusNotifierItems')):
        service, path = str(item).split('/', 1)
        if not bus.name_has_owner(service):
            continue
        icon = dbus.Interface(bus.get_object(service, '/' + path), PROPS)
        target = dbus.Interface(bus.get_object(service, icon.Get(ITEM, 'Menu')), MENU)
        _, layout = target.GetLayout(0, -1, ['label', 'type'])
        entries = [(str(attrs.get('label', attrs.get('type', ''))).replace('_', ''), index)
                   for index, attrs, _ in layout[2]]
        if any(name == 'Quit Junban' for name, _ in entries):
            if action:
                target.Event(dict(entries)[action], 'clicked', dbus.Int32(0, variant_level=1), dbus.UInt32(0))
            return [name for name, _ in entries]
    return []


if __name__ == '__main__':
    DBusGMainLoop(set_as_default=True)
    watcher = Watcher(dbus.SessionBus())
    Path(os.environ['HOME'], 'tray-ready').touch()
    GLib.MainLoop().run()

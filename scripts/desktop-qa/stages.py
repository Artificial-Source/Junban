"""Startup checkpoints, each stamped when it happens instead of when a poll next looks.

Cheap probes run every few milliseconds, so a stamp is never later than one tick.
Event sources (AT-SPI announcements) stamp inside their own callback. A slow
probe that walks the application's accessibility tree is only a backstop for an
event that never came: it waits out a grace period, because walking a tree that
is still being built stalls the application and delays every other stamp.
"""
import time

from gi.repository import GLib

TICK_MS = 2
BACKSTOP_MS = 250
BACKSTOP_GRACE = 8


def observe(spawn_ns, probes, listen=None, backstop=None, timeout=30, grace=BACKSTOP_GRACE):
    """Return (values, stamps, backed_up): each stage's value, ns since spawn, and the stages a backstop found.

    probes:   name -> callable polled every TICK_MS until it returns a truthy value.
    listen:   callable(mark) -> cleanup, which calls mark(name, value) from an event.
    backstop: name -> callable polled every BACKSTOP_MS, once `grace` seconds have passed, for stages still unmet.
    """
    names = [*probes, *(backstop or {})]
    values, stamps, backed_up, failure = {}, {}, [], []
    loop = GLib.MainLoop()
    started = time.monotonic()
    deadline = started + timeout

    def mark(name, value):
        if name not in values:
            values[name] = value
            stamps[name] = time.monotonic_ns() - spawn_ns
            if len(values) == len(names):
                loop.quit()
            return True
        return False

    def guarded(step):
        def run():
            try:
                step()
            except BaseException as exc:  # GLib would swallow it and drop the timer.
                failure.append(exc)
                loop.quit()
                return False
            return not failure and len(values) < len(names)
        return run

    def tick():
        for name, probe in probes.items():
            if name not in values and (value := probe()):
                mark(name, value)
        if time.monotonic() >= deadline:
            loop.quit()

    def slow():
        if time.monotonic() - started >= grace:
            for name, probe in (backstop or {}).items():
                if name not in values and (value := probe()) and mark(name, value):
                    backed_up.append(name)

    cleanup = listen(mark) if listen else None
    GLib.timeout_add(TICK_MS, guarded(tick))
    GLib.timeout_add(BACKSTOP_MS, guarded(slow))
    try:
        loop.run()
    finally:
        if cleanup:
            cleanup()
    if failure:
        raise failure[0]
    if len(values) < len(names):
        raise TimeoutError('startup stages not observed: ' + ', '.join(n for n in names if n not in values))
    return values, stamps, backed_up

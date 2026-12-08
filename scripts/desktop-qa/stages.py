"""Startup checkpoints, each polled on its own so a reordered launch never hides a stage."""
import time


def observe(probes, spawn_ns, timeout=30, interval=.05):
    """Poll every unmet probe until all hold; return their values and ns since spawn.

    A probe stops running once it holds, so it may act on its first success.
    """
    values, stamps = {}, {}
    deadline = time.monotonic() + timeout
    while True:
        for name, probe in probes.items():
            if name not in values and (value := probe()):
                values[name] = value
                stamps[name] = time.monotonic_ns() - spawn_ns
        if len(values) == len(probes):
            return values, stamps
        if time.monotonic() >= deadline:
            raise TimeoutError('startup stages not observed: ' + ', '.join(n for n in probes if n not in values))
        time.sleep(interval)

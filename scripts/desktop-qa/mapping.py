"""Post-checkpoint Linux diagnostics only. Anonymous data is not assumed to be JavaScript heap."""
from collections import defaultdict
import re
from pathlib import Path

HEADER = re.compile(r'^[\da-f]+-[\da-f]+ ([rwxps-]{4}) [\da-f]+ [\da-f]+:[\da-f]+ \d+\s*(.*)$')
COUNTERS = {'Pss': 'pss', 'Private_Clean': 'private_clean', 'Private_Dirty': 'private_dirty',
            'Shared_Clean': 'shared_clean', 'Shared_Dirty': 'shared_dirty'}


def family(path, perms):
    s = path.lower()
    if path.endswith('/junban-desktop'):
        return 'junban_executable'
    if any(word in s for word in ('dmabuf', 'dma-buf', 'drm/', 'memfd:wayland', 'gbm_bo', '/dev/nvidia', 'renderd')):
        return 'graphics_surface_or_device_named'
    if any(word in s for word in ('libllvm', 'libgallium', 'swrast', 'dri.so', 'libmesa', 'libegl_mesa', 'libglx_mesa', 'libnvidia', 'libvulkan', 'libdrm')):
        return 'graphics_driver_mesa_llvm_nvidia'
    if any(word in s for word in ('libpipewire', 'libpulse', 'libasound', 'libopenal', 'gstreamer', '/libgst')):
        return 'audio_or_multimedia_library'
    if any(word in s for word in ('libwebkit', 'libjavascriptcore')):
        return 'webkit_jsc_library'
    if ('jit' in s or 'gigacage' in s or 'bmalloc' in s) and (not s.startswith('/') or 'memfd:' in s):
        return 'runtime_allocator_or_jit_named'
    if '.so' in s and s.startswith('/'):
        return 'other_shared_library'
    if 'memfd:' in s or '/sysv' in s or '/dev/shm' in s:
        return 'other_shared_memory_unknown_use'
    if not path or path.startswith('['):
        return 'anonymous_executable_unattributed' if 'x' in perms else 'anonymous_heap_stack_unattributed'
    return 'other_file_mapping'


def summarize(text):
    result = defaultdict(lambda: {v: 0 for v in COUNTERS.values()})
    current = None
    for line in text.splitlines():
        m = HEADER.match(line)
        if m:
            current = result[family(m[2], m[1])]
        elif current is not None:
            key, sep, value = line.partition(':')
            if sep and key in COUNTERS:
                current[COUNTERS[key]] += int(value.split()[0]) * 1024
    return dict(result)


def graphics_devices(pid):
    # Presence of a device FD is evidence of access, not GPU utilization or resident VRAM.
    devices = set()
    for fd in Path('/proc', str(pid), 'fd').iterdir():
        try:
            target = str(fd.readlink())
        except FileNotFoundError:
            continue  # FD closed after the directory listing.
        if target.startswith(('/dev/dri/', '/dev/nvidia')):
            devices.add(target)
    return sorted(devices)


def at_settled(snapshot):
    return [dict(pid=r['pid'], executable=r['executable'],
                 threads=sum(1 for _ in Path('/proc', str(r['pid']), 'task').iterdir()),
                 graphics_device_fds=graphics_devices(r['pid']),
                 families_bytes=summarize(Path('/proc', str(r['pid']), 'smaps').read_text()))
            for r in snapshot['processes']]

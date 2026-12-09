import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/desktop-qa'))
import mapping


class MappingTest(unittest.TestCase):
    def test_separates_executable_and_named_graphics_from_heap(self):
        report = mapping.summarize('''1000-2000 r-xp 00000000 00:01 12 /private/usr/bin/junban-desktop
Pss: 7 kB
2000-3000 rw-p 00000000 00:00 0 [heap]
Pss: 4 kB
Private_Dirty: 4 kB
3000-4000 rw-s 00000000 00:02 13 /dmabuf:surface
Pss: 2 kB
''')
        self.assertEqual(report['junban_executable']['pss'], 7168)
        self.assertEqual(report['anonymous_heap_stack_unattributed']['private_dirty'], 4096)
        self.assertEqual(report['graphics_surface_or_device_named']['pss'], 2048)

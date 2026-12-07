"""A settings error must win over another filesystem polling interval."""
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/desktop-qa'))
import lifecycle


class Node:
    def __init__(self, role, name='', children=()):
        self.role, self.name, self.children = role, name, children

    def get_role(self):
        return self.role

    def get_name(self):
        return self.name

    def get_text_iface(self):
        return None

    def get_child_count(self):
        return len(self.children)

    def get_child_at_index(self, index):
        return self.children[index]


class DownloadNoticeTest(unittest.TestCase):
    def test_product_error_preempts_file_timeout(self):
        ui = lifecycle.ui
        role = ui.Atspi.Role
        for alert_role in (role.ALERT, role.NOTIFICATION):
            with self.subTest(role=alert_role):
                dialog = Node(role.DIALOG, children=[Node(role.STATUS_BAR, 'Unrelated status'),
                                                     Node(role.ALERT, 'Previous error.')])

                def activate(_key):
                    dialog.children.append(Node(alert_role, children=[Node(role.PARAGRAPH, 'Export failed.')]))

                button = Mock()

                def observe(name=None, **opts):
                    return dialog if opts['role'] == 'dialog' else button

                def poll(label, predicate):
                    result = predicate()
                    self.assertTrue(result, 'would still be waiting for ' + label)
                    return result

                with patch.object(ui, 'observe', observe), patch.object(ui, 'key', activate), patch.object(ui, 'until', poll):
                    with self.assertRaisesRegex(RuntimeError, 'no-replace exported JSON: Export failed'):
                        lifecycle.download_from_button('Export', 'no-replace exported JSON', lambda: None)

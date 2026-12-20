"""Offline catalog maintenance on synthetic Python files only."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import check_catalog as catalog


class CatalogSyncTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(catalog, "PYTHON", root))
        self.enterContext(patch.object(catalog, "FACADES", {"demo": {"Demo": "demo"}}))
        self.enterContext(patch.object(catalog, "FUNCTIONS", {"demo": {"open_demo"}}))
        self.module = root / "harness_demo.py"
        self.file = root / "octave_capabilities.json"
        self.original = [
            {"name": "open_demo", "signature": "()", "async": False, "en": "Open it.", "fr": "Ouvrir."}
        ]
        self.file.write_text(json.dumps(self.original))
        self.source = '''raise AssertionError("the module must never be executed")
def open_demo():
    """Alternative phrasing."""
class Demo:
    def _internal(self): pass
'''
        self.module.write_text(self.source)

    def test_sync_collects_public_operations_and_refreshes_only_signatures(self):
        self.module.write_text(
            self.source.replace("def open_demo()", "async def open_demo(folder)")
            + '''
    async def find(self, value, /, *, limit=3):
        """Find a record by value.

        This extra paragraph is not needed in a search result.
        """
    @property
    def ready(self):
        """Check whether the resource is ready."""
    @staticmethod
    def select(key):
        """Select a key."""
    @classmethod
    def make(cls, value):
        """Create a resource."""
    def __call__(self):
        """Invoke the facade."""
'''
        )
        with self.assertRaisesRegex(AssertionError, "demo.find"):
            catalog.check()
        catalog.sync()
        catalog.check()
        rows = {r["name"]: r for r in json.loads(self.file.read_text())}
        self.assertEqual(
            list(rows), ["open_demo", "demo.find", "demo.ready", "demo.select", "demo.make", "demo"]
        )
        self.assertEqual(rows["open_demo"], {**self.original[0], "signature": "(folder)", "async": True})
        self.assertEqual(
            rows["demo.find"],
            {
                "name": "demo.find",
                "signature": "(value, /, *, limit=3)",
                "async": True,
                "en": "Find a record by value.",
            },
        )
        self.assertEqual(rows["demo.ready"]["signature"], "")
        self.assertEqual(rows["demo.select"]["signature"], "(key)")
        self.assertEqual(rows["demo.make"]["signature"], "(value)")
        self.assertEqual(rows["demo"]["signature"], "()")

    def test_no_changes_preserve_original_bytes(self):
        with patch.object(catalog.os, "replace", side_effect=AssertionError("unexpected rewrite")):
            self.assertEqual(catalog.sync(), [])
        self.assertEqual(self.file.read_text(), json.dumps(self.original))

    def test_missing_docstring_registration_or_stale_entry_blocks_write(self):
        for source, error in [
            (self.source + "    def confirm(self): pass\n", "docstring"),
            (self.source.replace("Demo:", "Renamed:"), "Demo"),
            (self.source.replace("def open_demo(", "def renamed("), "open_demo"),
            (self.source + "    def find(self): pass\n    def find(self): pass\n", "Duplicate"),
        ]:
            with self.subTest(error=error):
                self.module.write_text(source)
                with self.assertRaisesRegex(AssertionError, error):
                    catalog.sync()
                self.assertEqual(self.file.read_text(), json.dumps(self.original))
        self.module.write_text(self.source)
        for name in ("demo.removed", "open_demo", "not a valid name", ""):
            stale = json.dumps(self.original + [{**self.original[0], "name": name}])
            self.file.write_text(stale)
            for action in (catalog.check, catalog.sync):
                with self.assertRaises(AssertionError):
                    action()
                self.assertEqual(self.file.read_text(), stale)

    def test_registered_function_added_without_evaluating_source(self):
        catalog.FUNCTIONS["demo"].add("ping")
        self.module.write_text(self.source + '\ndef ping(target):\n    """Check connectivity."""\n')
        with self.assertRaisesRegex(AssertionError, "ping"):
            catalog.check()
        self.assertEqual(catalog.sync(), ["ping"])
        catalog.check()
        self.assertEqual(json.loads(self.file.read_text())[-1]["en"], "Check connectivity.")

    def test_interrupted_replace_preserves_catalog_and_removes_tempfile(self):
        self.module.write_text(self.source.replace("def open_demo()", "def open_demo(folder)"))
        before = set(self.file.parent.iterdir())
        with (
            patch.object(catalog.os, "replace", side_effect=OSError("interrupted")),
            self.assertRaises(OSError),
        ):
            catalog.sync()
        self.assertEqual(set(self.file.parent.iterdir()), before)
        self.assertEqual(self.file.read_text(), json.dumps(self.original))

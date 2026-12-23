"""Offline tests. No inference, downloads, or network access."""

import json
import os
import unittest
from http.client import IncompleteRead
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import check_catalog
import setup
from test_catalog_sync import CatalogSyncTests  # noqa: F401 — unittest discovers imported TestCase classes

d = setup.d


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(TemporaryDirectory())
        self.index = Path(tmp) / "state" / "index.bin"
        self.marker = self.index.with_name("enabled.json")
        self.bundle = Path(tmp) / "bundle" / "index.bin"
        self.shipped = d.BUNDLE
        self.enterContext(patch.object(d, "BUNDLE", self.bundle))
        self.enterContext(patch.object(d, "INDEX", self.index))
        self.enterContext(patch.dict(os.environ, HARNESS_NETWORK_MODE="enabled"))
        self.network = self.enterContext(
            patch.object(d, "_request", side_effect=AssertionError("Unexpected network call"))
        )
        self.digest = self.enterContext(patch.object(d, "model_digest", return_value="local"))
        self.pull = self.enterContext(patch.object(setup.subprocess, "run"))

        def vector(inputs, **kwargs):
            # Give the first two documents orthogonal directions so a query can override BM25.
            return [
                [float(t.startswith(d.DOCUMENT + "bash ")), float(not t.startswith(d.DOCUMENT + "bash "))]
                + [0.0] * (d.DIM - 2)
                for t in inputs
            ]

        self.embed = self.enterContext(patch.object(d, "embed", side_effect=vector))

    def test_benchmark_models_have_separate_spaces(self):
        import benchmark

        self.enterContext(patch.object(d, "_request", return_value={"embeddings": [[3, 4]]}))
        gemma = benchmark.Encoder("embeddinggemma:300m", 18248)
        self.assertEqual(gemma.query_prefix, "task: search result | query: ")
        self.assertEqual(gemma.document_prefix, "title: none | text: ")
        self.assertEqual(gemma.embed(["input"], 3), [[0.6, 0.8]])
        self.assertEqual(gemma.dim, 2)
        d._request.return_value = {"embeddings": [[1, 2, 3]]}
        with self.assertRaises(ValueError):
            gemma.embed(["input"], 3)
        qwen = benchmark.Encoder("qwen3-embedding:0.6b", 11434)
        self.assertIn("Instruct:", qwen.query_prefix)
        self.assertEqual(gemma.query_prefix, d.QUERY)
        self.assertEqual(gemma.document_prefix, d.DOCUMENT)
        self.assertEqual(qwen.document_prefix, "")
        self.assertIsNone(qwen.dim)

    def test_new_english_only_cards(self):
        card = {"name": "process.new", "en": "Describe a new operation."}
        self.assertEqual(d.document(card, "both"), "process.new Describe a new operation.")
        self.assertEqual(d.document(card, "fr"), d.document(card, "en"))

    def test_catalog(self):
        check_catalog.check()
        setup.check_bundle(self.shipped)

    def test_shipped_index_matches_catalog_offline(self):
        with self.assertRaises(FileNotFoundError):
            setup.check_bundle(self.bundle)
        catalog = self.bundle.with_name("catalog.json")
        catalog.parent.mkdir()
        catalog.write_bytes(d.CATALOG.read_bytes() + b"\n")
        with patch.object(d, "CATALOG", catalog), self.assertRaisesRegex(ValueError, "Stale"):
            setup.check_bundle(self.shipped)
        self.digest.assert_not_called()
        self.embed.assert_not_called()
        self.pull.assert_not_called()

    def test_explicit_setup_uses_bundle_disable_keeps_index_and_model(self):
        self.digest.return_value = setup.check_bundle(self.shipped)
        self.bundle.parent.mkdir()
        self.bundle.write_bytes(self.shipped.read_bytes())
        setup.main()
        self.assertEqual(self.index.read_bytes(), self.bundle.read_bytes())
        self.assertEqual(json.loads(self.marker.read_text()), {"version": 1, "enabled": True})
        self.digest.reset_mock()
        setup.main(disable=True)
        setup.main(disable=True)
        # An explicit refusal is stored, so the installer does not ask again.
        self.assertEqual(json.loads(self.marker.read_text()), {"version": 1, "enabled": False})
        self.assertEqual(self.index.read_bytes(), self.bundle.read_bytes())
        self.embed.assert_not_called()
        self.digest.assert_not_called()
        self.pull.assert_not_called()

    def test_refresh_uses_new_bundle_for_stale_cache(self):
        setup.main(build=True)
        self.assertTrue(self.bundle.exists())
        self.assertFalse(self.marker.exists())
        self.assertFalse(self.index.exists())
        self.embed.reset_mock()
        for stale in (None, b"old index"):
            if stale:
                self.index.parent.mkdir()
                self.index.write_bytes(stale)
            search = d.Discovery(role="main")
            self.assertTrue(search("shell command"))
            self.assertEqual(search.backend, "vector")
        self.assertEqual([len(c.args[0]) for c in self.embed.call_args_list], [1, 1])
        self.assertEqual(self.index.read_bytes(), b"old index")

    def test_other_model_builds_compatible_cache_without_altering_bundle(self):
        self.bundle.parent.mkdir()
        self.bundle.write_bytes(self.shipped.read_bytes())
        setup.main()
        self.embed.assert_called()
        self.assertNotEqual(self.index.read_bytes(), self.bundle.read_bytes())
        self.assertEqual(self.shipped.read_bytes(), self.bundle.read_bytes())
        self.embed.reset_mock()
        with patch.object(d, "_load", wraps=d._load) as load:
            self.assertTrue(d.Discovery(role="main")("shell command"))
            self.assertEqual([c.args[0] for c in load.call_args_list], [self.index])
        self.assertEqual(len(self.embed.call_args.args[0]), 1)

    def test_install_and_disable_cannot_race(self):
        with setup._exclusive(self.index.parent):
            for disable in (False, True):
                with self.assertRaises(BlockingIOError):
                    setup.main(disable=disable)
        self.digest.assert_not_called()
        self.pull.assert_not_called()
        setup.main(disable=True)

    def test_failed_install_does_not_enable(self):
        self.digest.side_effect = d.ModelMissing()
        self.pull.side_effect = OSError("Ollama missing")
        with self.assertRaises(OSError):
            setup.main()
        self.assertFalse(self.marker.exists())
        self.assertFalse(self.index.exists())
        self.pull.assert_called_once()
        self.digest.side_effect = None
        self.embed.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            setup.main()
        self.assertFalse(self.marker.exists())
        self.assertFalse(self.index.exists())
        self.assertFalse(self.bundle.exists())

    def test_permissions(self):
        for role in ("main", "solo", "manager", "leaf"):
            search = d.Discovery(role=role, reminders=True, filtered=True)
            self.assertEqual(bool(search("task.spawn")), role in ("main", "manager"))
            self.assertEqual(bool(search("task.fork")), role == "main")
            self.assertEqual(bool(search("team.roster")), role != "solo")
            self.assertTrue(search("task.finish"))
            for name in (
                "ui.show",
                "decide",
                "decide.models",
                "advise",
                "team.report",
                "shared",
                "shared.lots",
                "lots.release",
                "reminder.on_change",
                "compaction.status",
                "user.ask",
            ):
                self.assertEqual(search(name), [], name)
            self.assertTrue(search("shared.permissions"))
            self.assertTrue(search("reminder.before"))
        manager = d.Discovery(role="manager", access={"board": "write"})
        self.assertFalse(manager("shared.lots.create"))
        self.assertNotIn("authorize", manager("task.spawn")[0]["signature"])
        self.assertIn("authorize", d.Discovery(role="main", authorize=True)("task.spawn")[0]["signature"])
        self.assertTrue(manager("lots.reserve"))
        worker = d.Discovery(role="leaf", access={"foo": "read"}, report=True)
        self.assertTrue(worker("team.report"))
        self.assertTrue(worker("shared.lots.list"))
        self.assertIn("read-only", worker("shared")[0]["usage"])
        self.assertIn("read-only", worker("shared.lots")[0]["usage"])
        append = d.Discovery(role="manager", access={"space": "append"})
        self.assertIn("append", append("shared")[0]["usage"])
        self.assertIn("read-only", append("shared.lots")[0]["usage"])
        self.assertFalse(worker("lots.reserve"))
        d.configure(worker, False, "interactive")
        self.assertFalse(worker("user.ask"))
        main = d.Discovery(role="main", access={"*": "write"}, widgets=True, compaction=True)
        self.assertFalse(main("ui.show"))
        for name in ("widget.update", "flow.goto"):
            self.assertNotIn("handle", main(name)[0])
        d.configure(main, False, "off", "display")
        self.assertIn("ui.show", main("widget.update")[0]["handle"])
        self.assertIn("ui.flow", main("flow.goto")[0]["handle"])
        self.assertFalse(main("widget.wake_on"))
        for name in ("ui.show", "compaction.status", "lots.reserve"):
            self.assertTrue(main(name))
        d.configure(main, True, "notify")
        self.assertTrue(main("repl.image"))
        self.assertTrue(main("user.notify"))
        self.assertFalse(main("user.ask"))
        d.configure(main, False, "interactive")
        self.assertFalse(main("repl.image"))
        self.assertTrue(main("user.ask"))
        self.assertTrue(main("question.wait"))
        # The advisor can be switched on or off between turns. Other updates leave it unchanged.
        self.assertFalse(main("advise"))
        d.configure(main, False, "interactive", advisor=True)
        self.assertTrue(main("advise")[0]["async"])
        for intent in ("get advice from a stronger model", "demander conseil à un modèle plus fort"):
            self.assertEqual(main(intent)[0]["name"], "advise", intent)
        d.configure(main, False, "interactive")
        self.assertTrue(main("advise"))
        d.configure(main, False, "interactive", advisor=False)
        self.assertFalse(main("advise"))
        self.assertTrue(d.Discovery(role="manager", advisor=True)("advise"))
        for role in ("leaf", "solo"):
            self.assertFalse(d.Discovery(role=role)("advise"), role)
        self.embed.assert_not_called()

    def test_lexical(self):
        search = d.Discovery(role="main")
        self.assertIn(search("background command", limit=1)[0]["name"].split(".")[0], ("job", "process"))
        self.assertEqual(search.backend, "lexical")
        self.assertTrue(search("commande arrière-plan"))
        self.assertEqual(search("job.tail")[0]["handle"], "job = await process.start(command)")
        self.assertEqual(search("xyzqwerty"), [])
        self.assertEqual(search("task.nonexistent"), [])
        self.assertEqual(search("repl.read")[0]["async"], True)
        self.assertTrue(
            search("repl.read")[0]["usage"] == next(r["en"] for r in d._rows() if r["name"] == "repl.read")
        )
        for limit in (0, 9, True, 1.5):
            with self.assertRaises(ValueError):
                search("query", limit=limit)
        for intent in (False, " ", "x" * 513):
            with self.assertRaises(ValueError):
                search(intent)
        self.digest.assert_not_called()

    def test_optional_index(self):
        self.digest.side_effect = [d.ModelMissing(), "local", "local"]
        setup.main()
        self.digest.side_effect = None
        self.pull.assert_called_once()
        self.embed.reset_mock()
        setup.main()
        self.embed.assert_not_called()
        self.pull.reset_mock()
        for opts in ({"guest": True}, {"filtered": True}):
            search = d.Discovery(role="leaf", **opts)
            search("shell command")
            self.assertEqual(search.backend, "lexical")
        for mode in ("disabled", "restricted"):
            with patch.dict(os.environ, HARNESS_NETWORK_MODE=mode):
                search = d.Discovery(role="main")
                search("shell command")
                self.assertEqual(search.backend, "lexical")
        search = d.Discovery(role="solo")
        self.assertFalse(search("task.fork"))
        self.assertTrue(search("bash"))
        self.embed.assert_not_called()
        self.assertNotEqual(search("shell command")[0]["name"], "bash")
        self.assertEqual(search.backend, "vector")
        self.assertFalse(any(r["name"] == "task.spawn" for r in search("spawn agents", limit=8)))
        self.digest.return_value = "changed"
        self.assertTrue(search("shell command"))
        self.assertIn("unavailable", search.backend)
        self.digest.return_value = "local"
        for exc in (TimeoutError(), IncompleteRead(b""), ValueError()):
            self.embed.side_effect = exc
            self.assertTrue(search("shell command"))
            self.assertIn("unavailable", search.backend)
        self.pull.assert_not_called()

    def test_corrupt_and_interrupted_build(self):
        setup.main()
        setup.main(disable=True)
        data = self.index.read_bytes()
        for broken in (data[:80], data[:-1], data + b"!", data[:-60] + b"z" + data[-59:]):
            self.index.write_bytes(broken)
            search = d.Discovery(role="main")
            self.assertTrue(search("shell command"))
            self.assertIn("unavailable", search.backend)
        self.embed.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            setup.main()
        self.assertEqual(self.index.read_bytes(), broken)
        self.assertEqual(sorted(self.index.parent.iterdir()), sorted([self.index, self.marker]))

    def test_rank_and_normalization(self):
        self.assertEqual(d.rank({"b": 1, "c": 2, "a": 1}), ["c", "a", "b"])
        self.assertEqual(d.rank(d.Search.hybrid({"a": 100}, {"b": 1, "a": 0}))[0], "a")
        for invalid in ([], [0] * d.DIM, [float("nan")] * d.DIM):
            with self.assertRaises(ValueError):
                d._normalized(invalid)


if __name__ == "__main__":
    unittest.main()

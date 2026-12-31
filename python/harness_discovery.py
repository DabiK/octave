"""Search installed Octave capabilities. The host still checks every operation."""

import hashlib
import json
import math
import os
import re
import sys
import unicodedata
from collections import Counter
from functools import lru_cache
from pathlib import Path

CATALOG = Path(__file__).with_name("octave_capabilities.json")
INDEX = CATALOG.parent.parent / ".harness-state" / "discovery" / "embeddinggemma-v1.bin"
BUNDLE = CATALOG.parent.parent / "tools" / "discovery" / INDEX.name
MODEL = "embeddinggemma:300m"
DIM = 768
QUERY = "task: search result | query: "
DOCUMENT = "title: none | text: "
STOP = frozenset(
    """a an and are as at be by can could do does for from how i in into is it me my of on or that the this to up want which with would you
au aux avec ce ces cette d dans de des du en et est il j je l la le les ma me mes mon ou par peux pour qu quelle que qui sur tu un une voudrais comment""".split()
)


def tokens(text):
    ascii_text = unicodedata.normalize("NFKD", text.casefold()).encode("ascii", "ignore").decode()
    return [w for w in re.findall("[a-z0-9]+", ascii_text) if w not in STOP]


def document(row, language):
    languages = ("en", "fr") if language == "both" and row.get("fr") else (language,)
    return row["name"] + " " + " ".join(row.get(key) or row["en"] for key in languages)


class Search:
    """BM25 and exact cosine search on the same operation descriptions."""

    def __init__(self, rows, language="both"):
        self.rows = {r["name"]: r for r in rows}
        self.docs = {k: document(r, language) for k, r in self.rows.items()}
        self.counts = {k: Counter(tokens(d)) for k, d in self.docs.items()}
        self.avg = sum(c.total() for c in self.counts.values()) / max(len(rows), 1)
        df = Counter(term for c in self.counts.values() for term in c)
        self.idf = {w: math.log(1 + (len(rows) - n + 0.5) / (n + 0.5)) for w, n in df.items()}

    def lexical(self, query):
        terms = set(tokens(query)) & self.idf.keys()
        scores = {}
        for name, counts in self.counts.items():
            length = 1.2 * (0.25 + 0.75 * counts.total() / self.avg)
            score = sum(self.idf[t] * counts[t] * 2.2 / (counts[t] + length) for t in sorted(terms))
            if score > 0:
                scores[name] = score
        return scores

    @staticmethod
    def semantic(vectors, query_vector):
        return {k: math.sumprod(v, query_vector) for k, v in vectors.items()}

    @staticmethod
    def hybrid(lexical, semantic):
        # Weighted reciprocal ranks keep BM25 magnitudes independent of cosine scales.
        scores = Counter()
        for weight, items in ((0.4, lexical), (0.6, semantic)):
            for i, k in enumerate(rank(items), 1):
                scores[k] += weight / (5 + i)
        return dict(scores)


def rank(scores):
    return sorted(scores, key=lambda k: (-scores[k], k))


def _normalized(values, dimension=DIM):
    if len(values) != dimension or dimension <= 0:
        raise ValueError("Unexpected local model dimensions")
    size = math.hypot(*values)
    if not math.isfinite(size) or not size:
        raise ValueError("Invalid embedding")
    return [x / size for x in values]


def _request(method, endpoint, body=None, timeout=3, *, port=11434):
    # Direct loopback connection only. Never follow redirects, inherit proxies or use an API key.
    from http.client import HTTPConnection

    conn = HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        conn.request(
            method, endpoint, json.dumps(body) if body else None, {"Content-Type": "application/json"}
        )
        response = conn.getresponse()
        if response.status != 200:
            raise OSError(f"Local Ollama returned status {response.status}")
        return json.loads(response.read(4_000_000))
    finally:
        conn.close()


class ModelMissing(OSError):
    pass


def model_digest():
    data = _request("GET", "/api/tags")
    for row in data["models"]:
        if row["model"] == MODEL:
            return row["digest"]
    raise ModelMissing(f"Install {MODEL} with ollama pull {MODEL}")


def embed(inputs, timeout=3):
    data = _request(
        "POST", "/api/embed", dict(input=inputs, model=MODEL, truncate=False, keep_alive="5m"), timeout
    )
    if len(data["embeddings"]) != len(inputs):
        raise ValueError("Incomplete embedding response")
    return [_normalized(v) for v in data["embeddings"]]


def _header(digest):
    return dict(
        model=MODEL,
        digest=digest,
        dim=DIM,
        document_prefix=DOCUMENT,
        query_prefix=QUERY,
        catalog=hashlib.sha256(CATALOG.read_bytes()).hexdigest(),
        version=1,
    )


def _load(path, names, digest):
    import struct

    with path.open("rb") as f:
        if json.loads(f.readline(1024)) != _header(digest):
            raise ValueError("Stale discovery index")
        count = len(names) * DIM * 4
        raw = f.read(count)
        if len(raw) != count or f.read(33) != hashlib.sha256(raw).digest():
            raise ValueError("Invalid discovery index checksum")
        vectors = {k: _normalized(v) for k, v in zip(names, struct.iter_unpack(f"<{DIM}f", raw), strict=True)}
    return vectors


def _installed_vectors(names, digest):
    # A checkout update can bring a new catalog and bundle together. Never
    # rebuild or write into the checkout from an agent's Python session.
    try:
        return _load(INDEX, names, digest)
    except (OSError, ValueError):
        return _load(BUNDLE, names, digest)


@lru_cache(maxsize=1)
def _rows():
    return json.loads(CATALOG.read_text(encoding="utf-8"))


_HANDLES = {
    "job": "job = await process.start(command)",
    "widget": "widget = await ui.show(html)",
    "flow": "flow = await ui.flow(spec)",
    "view": "view = await ui.view(spec, data)",
    "question": "question = await user.ask(text)",
    "lots": "async with shared.lots(space, *ids) as lots:",
}


def _card(row, profile):
    card = {key: row[key] for key in ("name", "signature", "async")}
    card["usage"] = row["en"] + (" " + row["usage"] if "usage" in row else "")
    if not profile._authorize and row["name"] in ("task.spawn", "task.fork", "task.run"):
        card["signature"] = card["signature"].replace(", authorize=None", "")
        if row["name"] == "task.spawn":
            card["usage"] = card["usage"].split(". ", 1)[0] + "."
    name = row["name"]
    if name in ("shared", "shared.lots") and profile._role in ("leaf", "manager"):
        if "write" not in profile._rights:
            card["usage"] = (
                "Use async with for read-only access to the selected lots."
                if name == "shared.lots"
                else "Use async with to read shared data and append only where permitted."
                if "append" in profile._rights
                else "Use async with for read-only access to shared lists and dictionaries."
            )
        card["usage"] += " Check shared.permissions for each space."
    family = name.split(".")[0]
    constructor = {"widget": "ui.show", "flow": "ui.flow", "view": "ui.view"}.get(family)
    if constructor and not profile._visible(constructor):
        card["usage"] += " Requires an existing handle."
    elif handle := _HANDLES.get(family):
        card["handle"] = handle
    return card


class Discovery:
    """discover() lists families. discover(intent, limit=3) returns ranked suggestions.
    Exact names return one card or []. Inspect .backend to see the last search mode.
    Results are suggestions, not authorization checks. Do not include secrets in queries.
    """

    def __init__(
        self,
        *,
        role,
        widgets=False,
        reminders=False,
        schedules=False,
        compaction=False,
        images=False,
        filtered=False,
        authorize=False,
        report=False,
        access=None,
        guest=False,
        advisor=False,
        actions_only=False,
    ):
        self._role = role
        self._actions_only = actions_only
        self._rights = frozenset((access or {}).values())
        self._authorize = authorize and role == "main"
        self._tags = set()
        self._widgets = widgets
        if not widgets:
            self._tags.update(("ui", "widget", "flow", "view"))
        else:
            self._tags.update(("ui.show", "ui.flow", "ui.view", "widget.wake_on", "widget.wake_off"))
        if not reminders:
            self._tags.add("reminder")
        if not schedules:
            self._tags.add("schedule")
        if not compaction:
            self._tags.add("compaction")
        if not images:
            self._tags.add("repl.image")
        self._tags.update(("user.ask", "question", "user.notify"))
        if filtered:
            self._tags.add("decide")
        if not advisor:
            self._tags.add("advise")
        if role == "solo":
            self._tags.add("team")
        if not report:
            self._tags.add("team.report")
        if role in ("manager", "leaf"):
            self._tags.update(("user", "question", "shared.lots.create"))
        if os.environ.get("HARNESS_NETWORK_MODE") == "disabled":
            self._tags.add("web")
        if role != "main":
            self._tags.update(("task.fork", "task.checkpoint", "task.diff", "task.merge", "task.discard"))
        if not access:
            self._tags.update(("shared", "lots", "reminder.on_change"))
        elif "write" not in self._rights:
            self._tags.update(("shared.lots.create", "lots.reserve", "lots.release"))
        self._index = None
        self._vectors = None
        self._local = not (
            filtered or guest or os.environ.get("HARNESS_NETWORK_MODE") in ("disabled", "restricted")
        )
        self.backend = "idle"

    def _visible(self, name):
        family = name.split(".")[0]
        if family == "task" and self._role in ("leaf", "solo"):
            return name in ("task.request", "task.finish")
        if name in ("shared.me", "shared.permissions"):
            return True
        return name not in self._tags and family not in self._tags

    def _actions(self):
        if self._role not in ("main", "solo"):
            return {}
        return {
            op["name"]: {"name": op["name"], "signature": op.get("signature", "(name, **args)"), "async": True,
                         "fr": op.get("fr", ""),
                         "en": op["description"], "usage": op["usage"]}
            for name in ("harness_bot", "harness_plugins") if (module := sys.modules.get(name)) is not None
            for op in module._operations()
        }

    def __call__(self, intent=None, *, limit=3):
        if type(limit) is not int or not 1 <= limit <= 8:
            raise ValueError("limit must be between 1 and 8")
        if intent is not None and (not isinstance(intent, str) or not 1 <= len(intent.strip()) <= 512):
            raise ValueError("Use a short intent (1 to 512 characters) or discover()")
        if self._index is None:
            self._index = Search([] if self._actions_only else [r for r in _rows() if self._visible(r["name"])])
        index = self._index
        if intent is None:
            self.backend = "catalog"
            return sorted({k.split(".")[0] for k in index.rows.keys() | self._actions().keys()})
        q = intent.strip()
        builtin = not self._actions_only and any(q == r["name"] for r in _rows())
        if builtin or re.fullmatch(r"[a-z_]\w*(?:\.\w+)+", q):
            self.backend = "exact"
            row = index.rows.get(q) if builtin else self._actions().get(q)
            return [_card(row, self)] if row else []
        else:
            scores = None
            self.backend = "lexical"
            # No cached grants or vectors for live actions. Rank matching actions
            # and built-ins in one BM25 search, with one shared result limit.
            actions = self._actions()
            if self._actions_only or actions and Search(list(actions.values())).lexical(q):
                index = Search([*index.rows.values(), *actions.values()])
            elif self._local and (INDEX.is_file() or BUNDLE.is_file()):
                from http.client import HTTPException

                try:
                    digest = model_digest()
                    if self._vectors is None or self._digest != digest:
                        full = _installed_vectors([r["name"] for r in _rows()], digest)
                        self._digest = digest
                        self._vectors = {k: full[k] for k in index.rows}
                    vector = embed([QUERY + q])[0]
                    scores = index.semantic(self._vectors, vector)
                    self.backend = "vector"
                except (OSError, ValueError, TypeError, KeyError, ArithmeticError, HTTPException):
                    self.backend = "lexical (local index unavailable)"
            if scores is None:
                scores = index.lexical(q)
            names = rank(scores)[:limit]
        return [_card(index.rows[k], self) for k in names]

    def __reduce__(self):
        raise TypeError("Discovery is bound to the current kernel")


def configure(discovery, images, interface, widgets="off", advisor=None):
    # The model, the host UI and the advisor can change between turns.
    if not isinstance(discovery, Discovery):
        return
    tags = discovery._tags
    if discovery._widgets:
        tags.update(("ui.show", "ui.flow", "ui.view", "widget.wake_on", "widget.wake_off"))
        if widgets in ("display", "wake"):
            tags.difference_update(("ui.show", "ui.flow", "ui.view"))
        if widgets == "wake":
            tags.difference_update(("widget.wake_on", "widget.wake_off"))
    if images:
        tags.discard("repl.image")
    else:
        tags.add("repl.image")
    if advisor is not None:
        (tags.discard if advisor else tags.add)("advise")
    if discovery._role in ("main", "solo"):
        tags.update(("user.ask", "question", "user.notify"))
        if interface in ("notify", "interactive"):
            tags.discard("user.notify")
        if interface == "interactive":
            tags.difference_update(("user.ask", "question"))
    discovery._index = discovery._vectors = None

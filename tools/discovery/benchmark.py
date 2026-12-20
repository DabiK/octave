"""Paired FR/EN retrieval experiment. Does not call a generative model."""

import argparse
import hashlib
import json
import math
import random
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))
import harness_discovery as d


def clock():
    return time.perf_counter_ns() / 1e6


def timed(times, key, fn, *args):
    start = clock()
    answer = fn(*args)
    times.setdefault(key, []).append(clock() - start)
    return answer


def describe(xs):
    xs = sorted(xs)
    return dict(
        n=len(xs),
        median=statistics.median(xs),
        p95=xs[math.ceil(0.95 * len(xs)) - 1],
        mean=statistics.mean(xs),
    )


def metrics(rows):
    return dict(
        n=len(rows),
        **{key: statistics.mean(r[key] for r in rows) for key in ("hit1", "recall3", "all3", "all5", "mrr")},
    )


def paired(diffs):
    rng = random.Random(2037)
    draws = sorted(statistics.mean(rng.choices(diffs, k=len(diffs))) for _ in range(3000))
    return dict(
        mean=statistics.mean(diffs),
        lo=draws[74],
        hi=draws[2924],
        wins=sum(x > 0 for x in diffs),
        losses=sum(x < 0 for x in diffs),
    )


QWEN_QUERY = "Instruct: Given a user intent, retrieve the Octave Python capability that performs the requested operation.\nQuery: "


class Encoder:
    """Offline-model benchmark adapter. No automatic model downloads or changes to Octave settings."""

    def __init__(self, model, port):
        self.model = model
        self.port = port
        self.dim = None
        gemma = model == "embeddinggemma:300m"
        self.query_prefix = d.QUERY if gemma else QWEN_QUERY
        self.document_prefix = d.DOCUMENT if gemma else ""

    def digest(self):
        models = d._request("GET", "/api/tags", port=self.port)["models"]
        for item in models:
            if item["model"] == self.model:
                self.size = item["size"]
                return item["digest"]
        raise d.ModelMissing(f"Install {self.model} on the selected local Ollama server first")

    def embed(self, inputs, timeout):
        body = dict(input=inputs, model=self.model, truncate=False, keep_alive="5m")
        values = d._request("POST", "/api/embed", body, timeout, port=self.port)["embeddings"]
        if not inputs or len(values) != len(inputs):
            raise ValueError("Incomplete embedding response")
        if self.dim is None:
            self.dim = len(values[0])
        return [d._normalized(v, self.dim) for v in values]


def evaluate(queries, rows, mode, encoder=None):
    encoder = encoder or Encoder(d.MODEL, 11434)
    names = {r["name"] for r in rows}
    assert len(names) == len(rows) and len({q["id"] for q in queries}) == len(queries)
    assert all(
        set(q["targets"]) <= names and bool(q["targets"]) == (q["kind"] != "negative") for q in queries
    )
    times = {}
    engines = {}
    vectors = {}
    langs = ("en", "fr", "both")
    if mode != "lexical":
        digest = encoder.digest()
        start = clock()
        encoder.embed([encoder.query_prefix + "Find an Octave capability"], timeout=60)
        warmup = clock() - start
    for language in langs:
        engine = engines[language] = timed(times, "build_" + language, d.Search, rows, language)
        if mode == "lexical":
            continue
        docs = [encoder.document_prefix + doc for doc in engine.docs.values()]
        vecs = []
        for i in range(0, len(docs), 12):
            vecs.extend(timed(times, "batch_" + language, encoder.embed, docs[i : i + 12], 60))
        vectors[language] = dict(zip(engine.docs, vecs, strict=True))
    records = []
    work = [(q, lang) for q in queries for lang in ("fr", "en")]
    random.Random(913).shuffle(work)
    for q, lang in work:
        text = q[lang]
        targets = set(q["targets"])
        if mode != "lexical":
            v = timed(times, "embed_query", encoder.embed, [encoder.query_prefix + text], 15)[0]
        for language, engine in engines.items():
            lex = timed(times, "bm25", engine.lexical, text)
            arms = {"lexical": lex}
            if mode != "lexical":
                sem = timed(times, "cosine", engine.semantic, vectors[language], v)
                arms.update(vector=sem, hybrid=timed(times, "fusion", engine.hybrid, lex, sem))
            for method, scores in arms.items():
                ids = d.rank(scores)
                first = next((i for i, k in enumerate(ids, 1) if k in targets), None)
                r = dict(
                    id=q["id"],
                    kind=q["kind"],
                    query=lang,
                    index=language,
                    method=method,
                    top=ids[:5],
                    top_score=scores[ids[0]] if ids else None,
                )
                if targets:
                    r.update(
                        hit1=int(first == 1),
                        mrr=1 / first if first else 0,
                        recall3=len(set(ids[:3]) & targets) / len(targets),
                        all3=int(targets <= set(ids[:3])),
                        all5=int(targets <= set(ids[:5])),
                    )
                records.append(r)
    methods = list(arms)
    summary = {}
    comparisons = {}
    coverage_comparisons = {}
    for ix in langs:
        for lang in ("fr", "en", "paired"):
            groups = {}
            coverage = {}
            for method in methods:
                key = "/".join([ix, lang, method])
                group = [
                    r
                    for r in records
                    if r["index"] == ix and r["method"] == method and lang in (r["query"], "paired")
                ]
                neg = [r for r in group if r["kind"] == "negative"]
                valid = [r for r in group if r["kind"] != "negative"]
                groups[method] = {
                    q["id"]: statistics.mean(r["hit1"] for r in valid if r["id"] == q["id"])
                    for q in queries
                    if q["targets"]
                }
                coverage[method] = {
                    q["id"]: statistics.mean(r["all3"] for r in valid if r["id"] == q["id"])
                    for q in queries
                    if q["targets"]
                }
                summary[key] = dict(
                    **metrics(valid),
                    negative_nonempty=sum(bool(r["top"]) for r in neg),
                    negative_n=len(neg),
                    by_kind={
                        kind: metrics([r for r in valid if r["kind"] == kind])
                        for kind in sorted({r["kind"] for r in valid})
                    },
                )
                print(
                    key,
                    *(round(summary[key][m] * 100, 1) for m in ("hit1", "all3", "all5", "mrr")),
                    flush=True,
                )
            if mode != "lexical" and lang == "paired":
                for x, y in [("hybrid", "vector"), ("hybrid", "lexical"), ("vector", "lexical")]:
                    comparisons[f"{ix}/{x}-{y}"] = paired([groups[x][i] - groups[y][i] for i in groups[x]])
                    coverage_comparisons[f"{ix}/{x}-{y}"] = paired(
                        [coverage[x][i] - coverage[y][i] for i in coverage[x]]
                    )
    if mode != "lexical":
        assert encoder.digest() == digest
    return dict(
        operations=len(rows),
        pairs=len(queries),
        summary=summary,
        comparisons=comparisons,
        comparisons_all3=coverage_comparisons,
        model=None
        if mode == "lexical"
        else dict(
            name=encoder.model, digest=digest, warmup_ms=warmup, dimensions=encoder.dim, bytes=encoder.size
        ),
        milliseconds={k: describe(vs) for k, vs in times.items()},
        predictions=records,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--lexical-only", action="store_true")
    parser.add_argument(
        "--model",
        choices=("qwen3-embedding:0.6b", "qwen3-embedding:4b", "embeddinggemma:300m"),
        default=d.MODEL,
    )
    parser.add_argument("--port", type=int, default=11434)
    parser.add_argument("--output", type=Path, default=Path(".harness-state/discovery/benchmark.json"))
    parser.add_argument("--queries", type=Path, default=Path(__file__).with_name("queries.json"))
    args = parser.parse_args()
    print("index/query/method hit@1 all@3 all@5 MRR (percent)")
    report = evaluate(
        json.loads(args.queries.read_text()),
        d._rows(),
        "lexical" if args.lexical_only else "all",
        Encoder(args.model, args.port),
    )
    report["sha256"] = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in (d.CATALOG, args.queries, Path(d.__file__), Path(__file__))
    }
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")

"""Lecture seule, depuis le lanceur. Aucune importation Python du dossier observé."""
import difflib
import json
import heapq
import math
import os
from pathlib import Path
import re
import sqlite3
import sys
from contextlib import closing, contextmanager

if os.name == "nt":
    import errno
    import io
    import msvcrt
    sys.path.append(os.path.dirname(__file__))
    import project_windows
else:
    import fcntl

STATE = Path(sys.argv[1]).resolve() / ".harness-state"
SESSION_ID = re.compile(r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
CONVERSATION = set()
for raw in sys.argv[2:]:
    if not SESSION_ID.fullmatch(raw):
        sys.exit("Invalid session ID.")
    CONVERSATION.add(raw)
STEPS = {"baseline": "Diagnosis", "implement": "Implementation", "validate": "Validation",
         "review": "Review", "deliver": "Delivery"}
LIMIT = 64
SESSIONS_LIMIT = 64_000


def busy(handle):
    if os.name == "nt":
        fd = handle.fileno()
        # Même octet réservé que dans harness_observe, hors du journal lisible.
        os.lseek(fd, 1 << 30, os.SEEK_SET)
        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
            return False
        except OSError as error:
            if error.errno == errno.EACCES:
                return True
            raise
        finally:
            os.lseek(fd, 0, os.SEEK_SET)
    try:
        fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    fcntl.flock(handle, fcntl.LOCK_UN)
    return False


def safe(path, limit):
    if path.resolve() != path or not path.is_file() or path.stat().st_size > limit or path.stat().st_nlink != 1:
        raise ValueError()


def safe_directory(path):
    return path.resolve() == path and not path.is_symlink() and not path.is_junction() and path.is_dir()


def sessions_of(folder):
    path = folder / "sessions"
    with os.scandir(folder) as entries:
        entry = next((item for item in entries if item.name == "sessions"), None)
    if entry is None:
        return None
    safe(path, SESSIONS_LIMIT)
    text = path.read_text(encoding="utf-8")
    found = set()
    for line in text.splitlines():
        line = line.strip()
        if SESSION_ID.fullmatch(line):
            found.add(line)
    return found


@contextmanager
def trace(path):
    if os.name == "nt":
        parts = path.relative_to(STATE.parent).parts
        with project_windows.folder(str(STATE.parent), parts[:-1]) as folder, \
                project_windows.source(folder, parts[-1], False) as data:
            info = os.fstat(data.fileno())
            if info.st_nlink != 1 or info.st_size > 512_000:
                raise ValueError()
            with io.TextIOWrapper(data, encoding="utf-8") as stream:
                yield stream
    else:
        safe(path, 512_000)
        with path.open(encoding="utf-8") as stream:
            yield stream


def observed(path):
    spans = {}
    truncated = False
    with trace(path) as stream:
        active = busy(stream)
        for line in stream:
            if not line.endswith("\n"):
                break
            event = json.loads(line)
            if event.get("truncated"):
                truncated = True
                continue
            number = event["id"]
            if not isinstance(number, int) or not 1 <= number <= 256:
                raise ValueError()
            if "function" in event:
                parent = event["parent"]
                depth = 0 if parent is None else spans[parent]["depth"] + 1
                spans[number] = dict(id=number, name=event["name"], kind=event["kind"],
                                     detail=event["function"] + "()", parent=parent, depth=depth,
                                     started=event["time"], status="running" if active else "interrupted")
            else:
                spans[number].update(status=event["status"], ended=event["time"])
    root = spans[1]
    return dict(id=path.stem, name=root["name"], origin="python", status=root["status"],
                started=root["started"], steps=list(spans.values()), truncated=truncated)


def original(name):
    if name not in ("quicksort", "mergesort", "find_first_in_sorted", "max_sublist_sum", "invoice"):
        return None
    folder = Path(__file__).resolve().parents[2] / "showcase/factory/cases"
    path = folder / ("refactor" if name == "invoice" else "quixbugs") / (name + ".py")
    if path.is_file():
        safe(path, 64000)
        return path.read_text()
    return None


def evidence(name, key, data):
    if key == "baseline":
        data = data.get("report", data)
    if "example" in data:
        example = data["example"]
        return f'{example["function"]}{example["args"]}\nExpected {example["expected"]}\nActual   {data.get("actual", data.get("error"))}', ""
    if "error" in data:
        return data["error"], ""
    if key == "implement" and "source" in data:
        source = data["source"]
        before = original(name)
        patch = "".join(difflib.unified_diff(before.splitlines(True), source.splitlines(True),
                                              "before", "candidate", n=1)) if before else ""
        who = "Supplied candidate" if data.get("manual") else "Saved candidate"
        return who + " · " + str(len(source.splitlines())) + " lines", patch or source
    if key == "validate" and data.get("ok"):
        return f'{data["count"]} checks passed', ""
    if key == "review":
        return data.get("reason", ""), ""
    if key == "deliver" and data.get("ok"):
        return f'{data["tests"]} checks · SHA-256 {data["sha256"]}', data["diff"]
    return "", ""


def factory(folder):
    file = folder / "state.db"
    safe(file, 16_000_000)
    safe(folder / "owner", 4096)
    with (folder / "owner").open("rb") as owner, closing(sqlite3.connect(file.as_uri() + "?mode=ro", uri=True, timeout=.08)) as db:
        active = busy(owner)
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("BEGIN")
        name, model, pause = db.execute("SELECT name,model,pause FROM run").fetchone()
        rows = db.execute("""SELECT id,step,status,started,ended,payload,current FROM attempts
                             ORDER BY current DESC, id DESC LIMIT 65""").fetchall()
    steps, previous = [], []
    for number, key, status, start, end, raw, current in reversed(rows[:64]):
        data = json.loads(raw) if raw else {}
        if status == "running" and not active:
            status = "interrupted"
        detail, patch = evidence(name, key, data)
        stats = data.get("stats")
        if stats is not None:
            stats = {k: stats[k] for k in ("calls", "cells", "tokens")}
        item = dict(id=number, name=STEPS[key], kind=key, status=status, started=start, ended=end,
                    detail=detail[:800], patch=patch[:6000], stats=stats, depth=0)
        if len(patch) > 6000:
            item["patch"] += "\n… excerpt truncated"
        (steps if current else previous).append(item)
    seen = {step["kind"] for step in steps}
    status = "running" if active else "paused"
    if steps and steps[-1]["status"] != "done":
        status = steps[-1]["status"]
    elif "deliver" in seen:
        status = "done"
    for index, (key, title) in enumerate(STEPS.items(), 1):
        if key not in seen:
            steps.append(dict(id=-index, kind=key, name=title, status="pending", depth=0))
    return dict(id=folder.name, name=name, origin="factory", status=status, model=model,
                started=min((r[3] for r in rows), default=file.stat().st_mtime), pause=bool(pause),
                steps=steps, previous=previous, truncated=len(rows) > 64)


def read():
    runs, ignored, archived = [], 0, 0
    workflows = STATE / "workflows"
    if safe_directory(workflows):
        latest = []
        with os.scandir(workflows) as entries:
            for entry in entries:
                path = Path(entry.path)
                if entry.name in CONVERSATION:
                    if not entry.is_dir(follow_symlinks=False) or not safe_directory(path):
                        continue
                    try:
                        with os.scandir(path) as files:
                            for file in files:
                                if not re.fullmatch(r"[a-f0-9]{32}\.jsonl", file.name) or file.is_symlink():
                                    continue
                                if not file.is_file(follow_symlinks=False):
                                    ignored += 1
                                    continue
                                try:
                                    modified = file.stat(follow_symlinks=False).st_mtime_ns
                                except OSError:
                                    ignored += 1
                                    continue
                                heapq.heappush(latest, (modified, Path(file.path)))
                                if len(latest) > LIMIT:
                                    heapq.heappop(latest)
                                    ignored += 1
                    except OSError:
                        ignored += 1
                elif re.fullmatch(r"[a-f0-9]{32}\.jsonl", entry.name):
                    if entry.is_symlink():
                        continue
                    try:
                        if entry.is_file(follow_symlinks=False):
                            archived += 1
                        else:
                            ignored += 1
                    except OSError:
                        ignored += 1
        for _, path in latest:
            try:
                run = observed(path)
                if not math.isfinite(run["started"]):
                    raise ValueError()
                json.dumps(run, allow_nan=False)
                runs.append(run)
            except (TypeError, KeyError, ValueError, IndexError, AttributeError, OSError, sqlite3.Error, RecursionError):
                ignored += 1
    factory_root = STATE / "factory"
    if safe_directory(factory_root):
        latest = []
        with os.scandir(factory_root) as entries:
            for entry in entries:
                if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", entry.name) or entry.is_symlink():
                    continue
                try:
                    if not entry.is_dir(follow_symlinks=False) or not safe_directory(Path(entry.path)):
                        continue
                except OSError:
                    ignored += 1
                    continue
                path = Path(entry.path)
                try:
                    sessions = sessions_of(path)
                except (TypeError, KeyError, ValueError, IndexError, AttributeError, OSError, UnicodeError):
                    ignored += 1
                    continue
                if not sessions:
                    # Sans registre ou sans session valide : exécution hors session, si c'en est une.
                    try:
                        os.stat(path / "state.db", follow_symlinks=False)
                    except OSError:
                        continue
                    archived += 1
                    continue
                if not sessions & CONVERSATION:
                    continue
                try:
                    modified = os.stat(path / "state.db", follow_symlinks=False).st_mtime_ns
                except OSError:
                    ignored += 1
                    continue
                heapq.heappush(latest, (modified, path))
                if len(latest) > LIMIT:
                    heapq.heappop(latest)
                    ignored += 1
        for _, path in latest:
            try:
                run = factory(path)
                if not math.isfinite(run["started"]):
                    raise ValueError()
                json.dumps(run, allow_nan=False)
                runs.append(run)
            except (TypeError, KeyError, ValueError, IndexError, AttributeError, OSError, sqlite3.Error, RecursionError):
                ignored += 1
    runs.sort(key=lambda run: run["started"], reverse=True)
    total = 0
    for index, run in enumerate(runs):
        total += len(json.dumps(run))
        if total > 1_500_000:
            ignored += len(runs) - index
            runs = runs[:index]
            break
    return dict(runs=runs, ignored=ignored, archived=archived)


print(json.dumps(read()))

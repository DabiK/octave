"""Atelier Octave. Chaque tentative publie son résultat en une transaction locale."""
import argparse
import difflib
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
STEPS = ("baseline", "implement", "validate", "review", "deliver")
ROLES = ("implement", "review")
CASES = {
    "quicksort": "Trier par pivot en conservant toutes les occurrences, y compris les doublons.",
    "mergesort": "Trier par fusion toute liste, y compris les listes vides et unitaires.",
    "max_sublist_sum": "Somme maximale d’une tranche contiguë, tranche vide autorisée. Temps linéaire.",
    "find_first_in_sorted": "Renvoyer le premier index de x ou -1 dans une liste triée, en temps logarithmique.",
    "invoice": "Déléguer le calcul du total de receipt à invoice, sans changer l’API, les arrondis ni le format.",
}


def emit(**data):
    print(json.dumps(data, ensure_ascii=False), flush=True)


def inputs(name):
    folder = "refactor" if name == "invoice" else "quixbugs"
    source = (HERE / "cases" / folder / (name + ".py")).read_text()
    digest = hashlib.sha256(source.encode())
    for file in ("factory.py", "agent.mjs", "offline.mjs", "check.py"):
        digest.update((HERE / file).read_bytes())
    return source, digest.hexdigest()


def verify(name, source):
    with tempfile.TemporaryDirectory() as cwd:
        result = subprocess.run([sys.executable, "-IS", HERE / "check.py", name], cwd=cwd,
                                env={}, input=source, text=True, capture_output=True, timeout=5)
        if result.returncode:
            return dict(ok=False, error="Programme invalide ou vérification interrompue.")
        return json.loads(result.stdout)


def agent(role, name, model, source, evidence, lock):
    env = {"PATH": os.environ["PATH"]}
    if model:
        env["OPENAI_API_KEY"] = os.environ["OPENAI_API_KEY"]
    with tempfile.TemporaryDirectory() as cwd:
        env["HOME"] = cwd
        target = Path(cwd) / "target.py"
        target.write_text(source)
        request = dict(role=role, name=name, model=model, parent=os.getpid(),
                       criteria=CASES[name], evidence=evidence)
        result = subprocess.run(["node", HERE / "agent.mjs"], input=json.dumps(request), cwd=cwd,
                                env=env, text=True, capture_output=True, timeout=140, pass_fds=(lock,))
        data = json.loads(result.stdout)
        if result.returncode:
            return {**data, "ok": False, "unknown": bool(model)}
        if role == "review":
            return {**data, "ok": data["approved"] is True}
        if target.is_symlink() or not target.is_file() or target.stat().st_size > 64_000:
            return dict(ok=False, error="Fichier cible invalide ou trop volumineux.")
        return {**data, "ok": True, "source": target.read_text()}


def perform(step, name, model, original, saved, feedback, lock, candidate):
    if step == "baseline":
        report = verify(name, original)
        return dict(ok=not report["ok"] and "count" in report, report=report)
    if step == "implement":
        if candidate is not None:
            return dict(ok=True, source=candidate, manual=True)
        return agent(step, name, model, original, dict(baseline=saved["baseline"], feedback=feedback), lock)
    source = saved["implement"]["source"]
    if step == "validate":
        return verify(name, source)
    diff = "".join(difflib.unified_diff(original.splitlines(True), source.splitlines(True),
                                        "a/target.py", "b/target.py"))
    if step == "review":
        return agent(step, name, model, source, dict(diff=diff, tests=saved["validate"]), lock)
    return dict(ok=True, diff=diff, sha256=hashlib.sha256(source.encode()).hexdigest(),
                tests=saved["validate"]["count"], review=saved["review"]["reason"])


def record_session(folder):
    session = os.environ.get("OCTAVE_SESSION_ID", "")
    if not re.fullmatch(r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}", session):
        return
    path = folder / "sessions"
    try:
        try:
            regular = stat.S_ISREG(path.lstat().st_mode)
        except FileNotFoundError:
            regular = None
        if regular is False:
            return
        if regular and session in {line.strip() for line in path.read_text(encoding="utf-8").splitlines()}:
            return
        flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0)
        descriptor = os.open(path, flags, 0o600)
        with os.fdopen(descriptor, "a", encoding="utf-8") as stream:
            stream.write(session + "\n")
    except (OSError, UnicodeError):
        return


def initialize(db, args):
    _, digest = inputs(args.case)
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE run (name TEXT, model TEXT, digest TEXT, pause INTEGER, candidate TEXT, feedback TEXT)")
        db.execute("INSERT INTO run VALUES (?,?,?,0,?,NULL)", (args.case, args.live, digest, args.candidate))
        db.execute("""CREATE TABLE attempts (
            id INTEGER PRIMARY KEY, step TEXT, status TEXT, started REAL, ended REAL,
            payload TEXT, current INTEGER DEFAULT 1)""")
        db.execute("CREATE UNIQUE INDEX one_per_step ON attempts(step) WHERE current=1")


def snapshot(db, active, detail=None):
    name, model, digest, pause = db.execute("SELECT name, model, digest, pause FROM run").fetchone()
    history = []
    saved = {}
    pending = None
    for number, step, status, start, end, raw, current in db.execute("SELECT * FROM attempts ORDER BY id"):
        data = json.loads(raw) if raw else {}
        if status == "running" and not active:
            status = "interrupted"
        item = dict(id=number, step=step, status=status, started=start, ended=end, current=bool(current))
        if "stats" in data:
            item["stats"] = data["stats"]
        if detail in (step, "all") or status in ("failed", "interrupted"):
            item["result"] = data
        history.append(item)
        if current:
            if status == "done":
                saved[step] = data
            else:
                pending = item
    next_step = next((s for s in STEPS if s not in saved), None)
    status = "done" if next_step is None else "running" if active else "paused"
    if pending:
        status = pending["status"]
    unknown = bool(model and pending and pending["step"] in ROLES and status == "interrupted")
    info = dict(case=name, model=model, digest=digest, status=status, next=next_step, active=active,
                pause_requested=bool(pause), retry_unknown=unknown, history=history)
    return info, saved


def drive(db, args, lock):
    info, saved = snapshot(db, False, "all")
    name, model = info["case"], info["model"]
    original, digest = inputs(name)
    if digest != info["digest"]:
        raise ValueError("Exercice ou scripts modifiés. Restaurer la version initiale ou choisir un nouvel identifiant.")
    if info["retry_unknown"] and not args.retry_unknown:
        raise ValueError("Appel réel interrompu, facturation possible. Confirmer avec --retry-unknown.")
    start = args.restart or info["next"]
    if start is None:
        if args.candidate is not None:
            raise ValueError("Utiliser --from implement pour remplacer le candidat livré.")
        emit(status="done", id=args.id)
        return
    if start not in saved and start != info["next"]:
        raise ValueError("Étapes préalables manquantes.")
    steps = STEPS[STEPS.index(start):]
    if args.pause_after and args.pause_after not in steps:
        raise ValueError("Pause antérieure au départ.")
    if args.candidate is not None and "implement" not in steps:
        raise ValueError("Repartir de implement pour changer le candidat.")
    if model and any(s in ROLES for s in steps) and not os.getenv("OPENAI_API_KEY"):
        raise ValueError("Accès réel demandé. Fournir OPENAI_API_KEY au contrôleur depuis le terminal.")
    candidate, previous = db.execute("SELECT candidate, feedback FROM run").fetchone()
    if args.candidate is not None or (args.restart and "implement" in steps):
        candidate = args.candidate
    feedback = next((a["result"] for a in reversed(info["history"])
                     if a["current"] and a["status"] == "failed" and a["step"] in ("validate", "review")),
                    json.loads(previous) if previous and not args.restart else None)
    with db:
        db.execute("UPDATE run SET pause=0, candidate=?, feedback=?", (candidate, json.dumps(feedback)))
        db.execute("UPDATE attempts SET status='interrupted' WHERE status='running'")
        db.executemany("UPDATE attempts SET current=0 WHERE step=?", [(s,) for s in steps])
    for step in steps:
        with db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT pause FROM run").fetchone()[0]:
                emit(status="paused", next=step)
                return
            number = db.execute("INSERT INTO attempts(step,status,started) VALUES (?,'running',?)",
                                (step, time.time())).lastrowid
        emit(id=args.id, step=step, attempt=number, status="running")
        if args.pace:
            time.sleep(args.pace)
        try:
            data = perform(step, name, model, original, saved, feedback, lock, candidate)
            status = "done" if data["ok"] else "interrupted" if data.get("unknown") else "failed"
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
            data = dict(ok=False, error=type(exc).__name__)
            status = "interrupted" if model and step in ROLES else "failed"
        with db:
            db.execute("UPDATE attempts SET status=?,ended=?,payload=? WHERE id=?",
                       (status, time.time(), json.dumps(data), number))
        emit(id=args.id, step=step, attempt=number, status=status, stats=data.get("stats"))
        if status != "done":
            raise ValueError(f"Arrêt à {step}. Consulter inspect {args.id} --detail {step}.")
        saved[step] = data
        if args.pause_after == step and step != STEPS[-1]:
            emit(status="paused", next=STEPS[STEPS.index(step)+1])
            return
    emit(id=args.id, status="done", tests=saved["deliver"]["tests"])


def is_active(owner):
    try:
        fcntl.flock(owner, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    fcntl.flock(owner, fcntl.LOCK_UN)
    return False


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=HERE / ".harness-state" / "factory")
    commands = parser.add_subparsers(dest="action", required=True)
    for action in ("run", "resume", "inspect", "pause", "list"):
        cmd = commands.add_parser(action)
        if action != "list":
            cmd.add_argument("id")
        if action == "run":
            cmd.add_argument("case", choices=CASES)
            cmd.add_argument("--live", metavar="openai/MODELE")
        if action in ("run", "resume"):
            cmd.add_argument("--pause-after", choices=STEPS)
            cmd.add_argument("--pace", type=float, default=0, help="Secondes par étape pour observer la démo")
            cmd.add_argument("--candidate", type=Path, help="Candidat manuel pour implement")
        if action == "resume":
            cmd.add_argument("--from", dest="restart", choices=STEPS)
            cmd.add_argument("--retry-unknown", action="store_true")
        if action == "inspect":
            cmd.add_argument("--detail", choices=(*STEPS, "all"))
    parser.set_defaults(restart=None, retry_unknown=False)
    args = parser.parse_args()
    if args.action in ("run", "resume"):
        if not math.isfinite(args.pace) or args.pace < 0:
            raise ValueError("Durée invalide.")
        if args.candidate:
            if not args.candidate.is_file() or args.candidate.stat().st_size > 64_000:
                raise ValueError("Candidat absent ou trop volumineux.")
            args.candidate = args.candidate.read_text()
    if args.action == "list":
        runs = []
        for file in sorted(args.root.glob("*/state.db")):
            try:
                with (file.parent / "owner").open("r") as owner, sqlite3.connect(file) as db:
                    db.execute("BEGIN")
                    info, saved = snapshot(db, is_active(owner))
                    attempts = info.pop("history")
                    stats = [a["stats"] for a in attempts if "stats" in a]
                    runs.append(dict(id=file.parent.name, case=info["case"], model=info["model"],
                                     status=info["status"], next=info["next"], attempts=len(attempts),
                                     tokens=sum(s["tokens"] for s in stats), tests=saved.get("deliver", {}).get("tests")))
            except (OSError, sqlite3.Error):
                runs.append(dict(id=file.parent.name, status="unavailable"))
        emit(runs=runs)
        return
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", args.id):
        raise ValueError("Identifiant invalide.")
    path = args.root / args.id
    file = path / "state.db"
    if args.action == "run":
        if args.live is not None and not re.fullmatch(r"openai/[A-Za-z0-9.-]+", args.live):
            raise ValueError("Modèle attendu au format openai/MODELE.")
        path.mkdir(parents=True, exist_ok=True)
    elif not file.is_file():
        raise ValueError("Exécution introuvable.")
    with (path / "owner").open("a") as owner, sqlite3.connect(file) as db:
        if args.action in ("inspect", "pause"):
            active = is_active(owner)
        else:
            try:
                fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ValueError("Exécution déjà active.") from None
        db.execute("PRAGMA synchronous=FULL")
        exists = db.execute("SELECT 1 FROM sqlite_master WHERE name='run'").fetchone()
        if args.action == "run":
            if exists:
                raise ValueError("Identifiant déjà utilisé. Utiliser resume.")
            initialize(db, args)
        elif not exists:
            raise ValueError("Initialisation incomplète. Relancer run.")
        if args.action == "inspect":
            db.execute("BEGIN")
            emit(id=args.id, **snapshot(db, active, args.detail)[0])
        elif args.action == "pause":
            if not active:
                raise ValueError("Exécution inactive.")
            db.execute("UPDATE run SET pause=1")
            emit(id=args.id, pause_requested=True)
        else:
            record_session(path)
            drive(db, args, owner.fileno())


if __name__ == "__main__":
    try:
        main()
    except (ValueError, sqlite3.Error, OSError) as exc:
        sys.exit(str(exc))

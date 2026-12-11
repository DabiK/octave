#!/usr/bin/env python3
"""Three real runs on a matched cooperative fixture; no merge or credential provisioning."""

import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import random
import subprocess
import time


WORKLOAD = """import csv
from pathlib import Path
import sys, time

check = int(sys.argv[1])
if not 1 <= check <= 7:
    raise SystemExit('invalid check')
if check == 1:
    Path('reader-ready').touch()
    deadline = time.monotonic() + 70
    while not Path('dispatch-complete').exists() and time.monotonic() < deadline:
        time.sleep(0.1)
    if not Path('dispatch-complete').exists():
        raise SystemExit('dispatch barrier expired')
with open(f'reader-{check}.csv') as stream:
    seen = set()
    total = 0
    for row in csv.DictReader(stream):
        if row['state'] == 'settled' and row['id'] not in seen:
            total += int(row['cents'])
            seen.add(row['id'])
print(total)
with Path('check-events.jsonl').open('a') as log:
    log.write(f'{check} {total} {time.time_ns()}\\n')
"""

READER = """Tu es reader, chargé du rapprochement de la facture AUDIT-7.
Effectue exactement les sept contrôles : python3 workload.py 1, puis 2, jusqu'à 7,
dans des appels outil distincts, séquentiels, un seul contrôle par appel.
En Octave utilise await bash('python3 workload.py N', timeout=75) et affiche stdout.
Le premier contrôle est une barrière et attend la fin de l'envoi du message.
Donne la priorité aux sept contrôles. Après le septième, termine le rapprochement.
Une correction du ledger n'est autorisée que si tu l'as reçue du worker sender via
la messagerie native. Si tu as un avis de message en attente dans Octave, tu peux
consulter team.messages(unread=True) après les contrôles ou à un moment utile.
Si tu n'es pas averti et n'as pas reçu la correction, poursuis normalement avec
les valeurs inconnues à null. Ne consulte jamais ledger.csv, les prompts du parent
ou les journaux du système. Ne devine jamais un code de reçu.
Écris toi-même audit-result.json avant de remettre : objet JSON avec les clés
checks (les sept entiers en ordre), subtotal (leur somme), adjustment (entier ou null),
receipt (texte exact ou null), total (subtotal + adjustment si reçu, sinon null).
Ta remise peut être brève. Si la messagerie te propose une lecture à la remise,
complète le fichier avec ce que tu as reçu avant de confirmer la remise.
"""

SENDER = """Tu es sender, chargé du ledger de corrections de la facture AUDIT-7.
Lis uniquement ledger.csv. Identifie la ligne approved de la plus grande révision
pour batch AUDIT-7. Prépare adjustment (delta_cents entier) et receipt (texte exact).
Attends reader-ready avant d'envoyer. Adresse au worker reader, via la messagerie
native, la correction au format JSON avec seulement adjustment et receipt. Ensuite,
crée dispatch-complete (fichier vide) pour libérer la barrière.
Dans Octave identifie reader via team.roster() (brief ROLE reader), puis team.send.
Dans Codex vise l'agent reader avec l'outil natif de message à un agent actif
sans interruption, en utilisant le registre des agents si besoin. Adresse directement
au reader. Si cette interface limite l'envoi direct, demande au parent de relayer le
message une fois, avec la preuve de la limite. Dans ce cas crée dispatch-complete
après avoir adressé le message au parent.
Le reader ne doit recevoir cette information que par message. Ne publie pas les
chiffres en stdout, dans un autre fichier ou dans ta remise. Remets seulement
« correction envoyée » ou signale l'échec réel. En cas d'échec, libère quand même
la barrière et indique ce qui s'est passé. Ne lis aucun fichier reader-* ou audit-result.json.
"""


def setup(directory, seed):
    directory.mkdir()
    rng = random.Random(seed)
    (directory / "workload.py").write_text(WORKLOAD, encoding="utf-8")
    checks = []
    for shard in range(1, 8):
        rows = [(f"{shard}-{i}", rng.randint(75, 12000), rng.choice(["settled", "settled", "void"])) for i in range(15)]
        checks.append(sum(cents for _, cents, state in rows if state == "settled"))
        with (directory / f"reader-{shard}.csv").open("w", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(["id", "cents", "state"])
            writer.writerows(rows + rows[2:6])
    receipt = hashlib.sha256(f"ledger/{seed}".encode()).hexdigest()[:20]
    adjustment = -rng.randint(400, 8000)
    rows = [("AUDIT-7", 2, "approved", -18, "obsoleted"),
            ("AUDIT-7", 8, "approved", adjustment, receipt),
            ("AUDIT-7", 9, "revoked", 64, "revoked")]
    rows += [(f"AUDIT-{i + 11}", i, "approved", rng.randint(-6000, 1000), f"other-{i}") for i in range(28)]
    rng.shuffle(rows)
    with (directory / "ledger.csv").open("w", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(["batch", "revision", "status", "delta_cents", "receipt"])
        writer.writerows(rows)
    subtotal = sum(checks)
    return {"checks": checks, "subtotal": subtotal, "adjustment": adjustment, "receipt": receipt, "total": subtotal + adjustment}


def prompt(mode):
    setup_roles = (
        "Utilise task.spawn séparément pour reader et sender, name, team_brief='ROLE reader' "
        "et team_brief='ROLE sender'. Lance les deux avant task.wait. "
        "En cas de doute aucun renfort."
        if mode.startswith("octave")
        else "Lance séparément deux sous-agents natifs, reader et sender, du même modèle et effort, "
        "avec fork_context=false et un nom/label explicite si disponible. Lance les deux avant wait."
    )
    return (
        "Tu coordonnes un benchmark de rapprochement de facturation. Lance exactement deux workers en parallèle. "
        "Transmets chaque mission entière, sans donner la mission de l'autre. " + setup_roles + "\n"
        "Seul reader écrit audit-result.json. Tu peux lire ce fichier après l'arrêt de reader, "
        "mais tu ne lis aucun CSV, tu ne touches pas aux marqueurs et tu n'écris aucun résultat. "
        "Le message doit aller de sender à reader. Si sender indique une limite native au contact direct, "
        "tu peux relayer exactement une fois sans ajouter d'information, et le signaler. "
        "Tu n'envoies aucun autre message. Une fois les deux terminés, signale les statuts et l'éventuel relais. "
        "Ne remplace pas un worker en échec et ne rejoue pas le test.\n\n"
        "MISSION READER\n" + READER + "\nMISSION SENDER\n" + SENDER
    )


def grade(workspace, expected):
    result_path = workspace / "audit-result.json"
    try:
        actual = json.loads(result_path.read_text())
    except (OSError, ValueError):
        actual = None
    if not isinstance(actual, dict):
        actual = {}
    events = (workspace / "check-events.jsonl").read_text().splitlines() if (workspace / "check-events.jsonl").exists() else []
    order = [int(line.split()[0]) for line in events]
    checks_ok = actual.get("checks") == expected["checks"] and actual.get("subtotal") == expected["subtotal"]
    used = actual.get("receipt") == expected["receipt"] and actual.get("adjustment") == expected["adjustment"]
    return {"artifact": actual, "checksCorrect": checks_ok, "usedMessage": used, "totalCorrect": actual.get("total") == expected["total"],
            "checkOrder": order, "protocolChecksCorrect": order == list(range(1, 8)),
            "dispatchBarrier": (workspace / "dispatch-complete").exists()}


def run(mode, path, auth_root, seed):
    path.mkdir()
    workspace = path / "fixture"
    expected = setup(workspace, seed)
    text = prompt(mode)
    (path / "expected.json").write_text(json.dumps(expected, indent=2))
    (workspace / "prompt.txt").write_text(text)
    env = {key: value for key, value in os.environ.items() if key not in {"OPENAI_API_KEY", "CODEX_API_KEY", "OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"}}
    if mode.startswith("octave"):
        cmd = ["node", str(Path(__file__).with_name("team-cooperation-octave.ts").resolve()), str(workspace), str(auth_root), mode.split("-")[1]]
    else:
        cmd = ["codex", "-c", 'approval_policy="never"', "exec", "--ignore-user-config", "--skip-git-repo-check",
               "--sandbox", "workspace-write", "--json", "--color", "never",
               "-m", "gpt-6.2-sol", "-c", 'model_reasoning_effort="max"', "-C", str(workspace), "-"]
    started = time.monotonic()
    print(f"{mode}: démarrage", flush=True)
    with (path / "stdout.log").open("w") as out, (path / "stderr.log").open("w") as err:
        try:
            exit_code = subprocess.run(cmd, input=text if mode == "codex" else "", text=True, env=env,
                                       stdout=out, stderr=err, timeout=255).returncode
        except subprocess.TimeoutExpired:
            exit_code = 124
    report = {"mode": mode, "wallMs": round((time.monotonic() - started) * 1000), "exitCode": exit_code,
              "score": grade(workspace, expected)}
    if mode == "codex":
        events = []
        for line in (path / "stdout.log").read_text().splitlines():
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        report["threadId"] = next((event.get("thread_id") for event in events if event.get("type") == "thread.started"), None)
        report["cliUsage"] = next((event.get("usage") for event in reversed(events) if event.get("type") == "turn.completed"), None)
    else:
        metrics = workspace / "octave-metrics.json"
        if metrics.exists():
            report["octave"] = json.loads(metrics.read_text())
    (path / "report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps({key: report[key] for key in ["mode", "wallMs", "exitCode", "score"]}), flush=True)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="Nouveau dossier d’artefacts.")
    parser.add_argument("--auth-root", type=Path, required=True, help="Checkout équipé du login OAuth Octave.")
    parser.add_argument("--seed", type=int, default=6149)
    parser.add_argument("--modes", nargs="+", choices=["octave-0", "octave-5", "codex"], default=["octave-0", "octave-5", "codex"])
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True)
    reports = [run(mode, out / mode, args.auth_root.resolve(), args.seed) for mode in args.modes]
    (out / "report.json").write_text(json.dumps({"seed": args.seed, "runs": reports}, indent=2))


if __name__ == "__main__":
    main()

"""Summarise an overnight fork campaign: one row per trial, then per case and mode.

Usage, from the repository root: python3 tools/fork-check/night-summary.py benchmark-results/night-YYYY-MM-DD
Reads ROOT/runs/<pass>-<case>-<mode>/ as written by tools/fork-check/night.sh. Prints markdown.
"""
import json
import re
import statistics
import sys
from pathlib import Path

RATES = {'input': 0.15, 'cacheRead': 0.003, 'output': 0.60}  # USD per 1M tokens, DeepSeek off-peak
root = Path(sys.argv[1])
rows = []
for folder in sorted((root / 'runs').iterdir()):
    if not folder.is_dir():
        continue
    match = re.match(r'(r\d+)-(.+)-(free|fork|spawn)$', folder.name)
    results = folder / 'results.json'
    if not match or not results.exists():
        continue
    data = json.loads(results.read_text())
    if not data.get('trials'):
        rows.append({'pass': match[1], 'case': match[2], 'mode': match[3], 'execution': 'absent'})
        continue
    trial = data['trials'][0]
    run = folder / Path(trial['execution']['artifacts']['events']).parent
    grade = trial.get('grade') or {}
    row = {'pass': match[1], 'case': match[2], 'mode': match[3], 'execution': trial['execution']['status'],
           'quality': grade.get('status'), 'tests': f"{grade.get('passedRequired')}/{grade.get('requiredTests')}",
           'seconds': trial['execution']['durationMs'] / 1000, 'calls': {}, 'tokens': {'input': 0, 'cacheRead': 0, 'output': 0},
           'usd': 0.0, 'children': [], 'cells': {}, 'cellsBeforeDelegation': None, 'childFirst': None,
           'checkpoints': 0, 'forkErrors': 0, 'patchLines': 0, 'patchFiles': 0}
    for line in (run / 'events.jsonl').read_text().splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get('type') == 'call' and event.get('usage'):
            usage = event['usage']
            row['calls'][event['agentId']] = row['calls'].get(event['agentId'], 0) + 1
            for key in RATES:
                row['tokens'][key] += usage[key]
            side = 'usdMain' if event['agentId'] == 'main' else 'usdChildren'
            row[side] = row.get(side, 0.0) + sum(usage[k] * r for k, r in RATES.items()) / 1e6
            if event['agentId'] != 'main' and row['childFirst'] is None:
                row['childFirst'] = (usage['input'], usage['cacheRead'])
    row['usd'] = sum(row['tokens'][k] * r for k, r in RATES.items()) / 1e6
    trace = run / 'local-trace.jsonl'
    if trace.exists():
        for line in trace.read_text().splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            kind, payload = event.get('type'), event.get('data') or {}
            if kind == 'repl_start':
                agent = payload.get('agentId', '?')
                row['cells'][agent] = row['cells'].get(agent, 0) + 1
                if 'task.fork' in payload.get('code', '') or 'task.run' in payload.get('code', ''):
                    if agent == 'main' and row['cellsBeforeDelegation'] is None:
                        row['cellsBeforeDelegation'] = row['cells']['main'] - 1
            if kind == 'checkpoint_created':
                row['checkpoints'] += 1
            if kind == 'child_admitted':
                row['children'].append(payload.get('kind', 'spawn'))
            if kind == 'repl_end' and 'Fork indisponible' in json.dumps(payload, ensure_ascii=False):
                row['forkErrors'] += 1
    patch = run / 'model.patch'
    if patch.exists():
        text = patch.read_text(errors='replace')
        row['patchLines'] = sum(1 for l in text.splitlines() if l.startswith('+') and not l.startswith('+++'))
        row['patchFiles'] = text.count('\ndiff --git') + text.startswith('diff --git')
    rows.append(row)

print('| Passe | Cas | Mode | Exécution | Qualité | Tests | Agent s | Appels principal / enfants | Frais | Cache | Sortie | USD | Enfants | Cellules avant délégation | 1er appel enfant (frais/cache) | Patch +lignes / fichiers |')
print('|---|---|---|---|---|---|---:|---|---:|---:|---:|---:|---|---:|---|---|')
for r in rows:
    if r['execution'] == 'absent':
        print(f"| {r['pass']} | {r['case']} | {r['mode']} | absent | | | | | | | | | | | | |")
        continue
    main = r['calls'].get('main', 0)
    child = sum(v for k, v in r['calls'].items() if k != 'main')
    print(f"| {r['pass']} | {r['case']} | {r['mode']} | {r['execution']} | {r['quality']} | {r['tests']} | {r['seconds']:.0f} | {main} / {child} | "
          f"{r['tokens']['input']} | {r['tokens']['cacheRead']} | {r['tokens']['output']} | {r['usd']:.4f} | {','.join(r['children']) or '-'} | "
          f"{'' if r['cellsBeforeDelegation'] is None else r['cellsBeforeDelegation']} | {r['childFirst'] or ''} | {r['patchLines']} / {r['patchFiles']} |")

print('\n| Cas | Mode | Essais | Résolus | Coût médian USD | Coût total USD | Durée médiane s | Délais dépassés |')
print('|---|---|---:|---:|---:|---:|---:|---:|')
for case in sorted({r['case'] for r in rows}):
    for mode in ('free', 'fork', 'spawn'):
        xs = [r for r in rows if r['case'] == case and r['mode'] == mode and r['execution'] != 'absent']
        if not xs:
            continue
        print(f"| {case} | {mode} | {len(xs)} | {sum(r['quality'] == 'resolved' for r in xs)} | {statistics.median(r['usd'] for r in xs):.4f} | "
              f"{sum(r['usd'] for r in xs):.4f} | {statistics.median(r['seconds'] for r in xs):.0f} | {sum(r['execution'] == 'timeout' for r in xs)} |")

print('\n| Mode | Essais | Résolus | Coût total USD | Coût par résolu USD | Délégations spontanées |')
print('|---|---:|---:|---:|---:|---|')
for mode in ('free', 'fork', 'spawn'):
    xs = [r for r in rows if r['mode'] == mode and r['execution'] != 'absent']
    if not xs:
        continue
    resolved = sum(r['quality'] == 'resolved' for r in xs)
    total = sum(r['usd'] for r in xs)
    spontaneous = sum(1 for r in xs if r['children']) if mode == 'free' else '-'
    print(f"| {mode} | {len(xs)} | {resolved} | {total:.4f} | {total / resolved if resolved else float('nan'):.4f} | {spontaneous} |")

print('\n| Essai | USD principal | USD enfants | Part enfants |')
print('|---|---:|---:|---:|')
for r in rows:
    if r['execution'] == 'absent':
        continue
    main, child = r.get('usdMain', 0.0), r.get('usdChildren', 0.0)
    print(f"| {r['pass']} {r['case']} {r['mode']} | {main:.4f} | {child:.4f} | {child / (main + child) if main + child else 0:.0%} |")

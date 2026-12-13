"""Summarise one code-bench campaign folder: quality, time, per-agent calls/tokens, delegation events."""
import json
import sys
from pathlib import Path

RATES = {'input': 0.15, 'cacheRead': 0.003, 'output': 0.60}  # USD per 1M, DeepSeek off-peak as in costs.md

folder = Path(sys.argv[1])
data = json.loads((folder / 'results.json').read_text())
for trial in data['trials']:
    run = folder / Path(trial['execution']['artifacts']['events']).parent
    grade = trial['grade'] or {}
    print(f"{folder.name}: exécution={trial['execution']['status']} qualité={grade.get('status')} "
          f"tests={grade.get('passedRequired')}/{grade.get('requiredTests')} durée_agent={trial['execution']['durationMs'] / 1000:.0f}s")
    agents = {}
    first = {}
    for line in (run / 'events.jsonl').read_text().splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get('type') == 'delegation_protocol':
            print('  protocole:', event['delegation'])
        if event.get('type') == 'call' and event.get('usage'):
            usage = event['usage']
            row = agents.setdefault(event['agentId'], {'calls': 0, 'input': 0, 'cacheRead': 0, 'output': 0})
            row['calls'] += 1
            for key in RATES:
                row[key] += usage[key]
            first.setdefault(event['agentId'], (usage['input'], usage['cacheRead']))
        if event.get('type') == 'agent_settled':
            agents.setdefault(event['agentId'], {'calls': 0, 'input': 0, 'cacheRead': 0, 'output': 0})['seconds'] = event['durationMs'] / 1000
    total = 0.0
    print('  agent     appels  frais    cache     sortie  1er appel (frais/cache)  durée   USD')
    for agent, row in agents.items():
        cost = sum(row[key] * rate for key, rate in RATES.items()) / 1e6
        total += cost
        print(f"  {agent:9} {row['calls']:6} {row['input']:7} {row['cacheRead']:8} {row['output']:7}  {str(first.get(agent)):22} {row.get('seconds', 0):6.0f}s {cost:.4f}")
    print(f"  total     {sum(r['calls'] for r in agents.values()):6} {sum(r['input'] for r in agents.values()):7} "
          f"{sum(r['cacheRead'] for r in agents.values()):8} {sum(r['output'] for r in agents.values()):7}  {'':22} {'':7} {total:.4f}")
    trace = run / 'local-trace.jsonl'
    if trace.exists():
        kinds = {}
        for line in trace.read_text().splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            text = json.dumps(event)
            for marker in ('checkpoint_created', 'child_admitted', 'task.fork', 'task.checkpoint', 'task.spawn', 'rlm.run'):
                if marker in text:
                    kinds[marker] = kinds.get(marker, 0) + 1
        print('  marqueurs de trace:', kinds)

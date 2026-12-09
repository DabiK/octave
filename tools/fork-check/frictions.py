"""Count recurring delegation frictions in the traces of an overnight campaign.

Usage, from the repository root: python3 tools/fork-check/frictions.py benchmark-results/night-YYYY-MM-DD
Per trial: cells, failed cells, cells spent guessing the shape of a delegation result or a repl.read page,
API signature probes, the principal's cells after the first remise, and sys.path fixes.
"""
import json
import re
import sys
from pathlib import Path

ROW_PROBE = re.compile(r'\b(type|vars|dir)\((row|rows|r|res|result|row\.result)\)|\b(row|rows|r)\.keys\(\)')
PAGE_PROBE = re.compile(r'\b(p|page)\.(text|keys\(\))|\btype\((p|page)\)')
SIGNATURE = re.compile(r'inspect\.signature\(task\.|help\(task')
SYSPATH = re.compile(r'sys\.path\.insert')

print('| Essai | Cellules principal / enfants | Cellules en erreur | Sonde du résultat délégué | Sonde de page repl.read | Sonde de signature | Cellules du principal après la remise | sys.path ajouté |')
print('|---|---|---:|---:|---:|---:|---:|---:|')
for folder in sorted((Path(sys.argv[1]) / 'runs').iterdir()):
    trace = folder / '01-correction-local-1' / 'local-trace.jsonl'
    if not folder.is_dir() or not trace.exists():
        continue
    cells, errors, row, page, signature, after, syspath = {}, 0, 0, 0, 0, 0, 0
    child_done = False
    for line in trace.read_text().splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        kind, data = event.get('type'), event.get('data') or {}
        if kind == 'task_finished' and data.get('agentId', 'main') != 'main':
            child_done = True
        if kind == 'repl_end':
            text = json.dumps(data.get('output', ''), ensure_ascii=False)
            if 'status=error' in text:
                errors += 1
        if kind != 'repl_start':
            continue
        agent, code = data.get('agentId', '?'), data.get('code', '')
        cells[agent] = cells.get(agent, 0) + 1
        if agent == 'main' and child_done:
            after += 1
            row += bool(ROW_PROBE.search(code))
        page += bool(PAGE_PROBE.search(code))
        signature += bool(SIGNATURE.search(code))
        syspath += bool(SYSPATH.search(code))
    main = cells.get('main', 0)
    children = sum(v for k, v in cells.items() if k != 'main')
    print(f"| {folder.name} | {main} / {children} | {errors} | {row} | {page} | {signature} | {after if child_done else '-'} | {syspath} |")

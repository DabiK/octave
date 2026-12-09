"""List, in order, every cell each agent ran in one trial trace, with delegation events."""
import json
import sys

width = int(sys.argv[2]) if len(sys.argv) > 2 else 230
for line in open(sys.argv[1]):
    event = json.loads(line)
    data, kind = event['data'], event['type']
    if kind == 'repl_start':
        print(f"[{data['agentId']}] " + data['code'].replace('\n', ' | ')[:width])
    if kind in ('checkpoint_created', 'child_admitted', 'task_finished'):
        print('   >>', kind, json.dumps(data, ensure_ascii=False)[:900])

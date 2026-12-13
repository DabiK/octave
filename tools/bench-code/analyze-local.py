"""Offline audit of saved local navigation trials. Never contacts a provider."""
import argparse
import hashlib
import json
from pathlib import Path
from statistics import median


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def rows(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def analyze(campaign, trial):
    execution = trial['execution']
    folder = campaign / Path(execution['artifacts']['events']).parent
    events = rows(folder / 'events.jsonl')
    trace = rows(folder / 'local-trace.jsonl')
    calls = {}
    agents = {}
    codes = {}
    declared = {}
    controls = []
    system_prompts = {}
    contracts = {}
    provider_settings = []
    for row in trace:
        data = row.get('data', {})
        agent = data.get('agentId')
        if row['type'] == 'agent_created':
            agents[agent] = {'model': data.get('model'), 'createdMonoNs': row['monoNs'], 'systemPromptHashes': []}
        if row['type'] == 'agent_settled':
            agents.setdefault(agent, {}).update({'durationMs': data['durationMs'], 'durationSource': 'host lifetime including cleanup', 'status': data.get('status'), 'resultStatus': data.get('resultStatus')})
        if row['type'] == 'model_input':
            context = data['context']
            calls[data['callId']] = {'agent': agent, 'purpose': data.get('purpose', 'agent'), 'seq': row['seq']}
            system_messages = [m for m in context.get('messages', []) if m.get('role') in ['system', 'developer']]
            prompt_text = json.dumps(system_messages, ensure_ascii=False, separators=(',', ':'))
            prompt_hash = digest(prompt_text)
            system_prompts[prompt_hash] = system_messages
            if agent not in contracts:
                first_user = next((m.get('content') for m in context.get('messages', []) if m.get('role') == 'user'), None)
                contracts[agent] = {'content': first_user, 'sha256': digest(first_user if isinstance(first_user, str) else json.dumps(first_user, ensure_ascii=False, separators=(',', ':')))}
            hashes = agents.setdefault(agent, {}).setdefault('systemPromptHashes', [])
            if prompt_hash not in hashes:
                hashes.append(prompt_hash)
        if row['type'] == 'message' and data.get('message', {}).get('role') == 'assistant':
            call = calls.get(data.get('callId'))
            if call is not None:
                message = data['message']
                call.update({'usage': message.get('usage'), 'stopReason': message.get('stopReason'), 'endSeq': row['seq']})
        if row['type'] == 'model_payload':
            payload = data.get('payload', {})
            setting = {k: payload[k] for k in ['model', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'reasoning_effort', 'reasoning'] if k in payload}
            setting['providerThinkingType'] = data.get('providerThinkingType')
            if setting not in provider_settings:
                provider_settings.append(setting)
        if row['type'] == 'cell_start':
            codes[(agent, data.get('cellId'))] = data.get('code', '')
        if row['type'] == 'task_finished':
            declared[agent] = data.get('result')
        if row['type'] == 'runtime_event' and data.get('event', {}).get('event') == 'host_request':
            request = data['event']['data']
            if request.get('type') in ['task.collect', 'task.wait', 'rlm.collect', 'task.list', 'rlm.list_subagents']:
                controls.append({'type': request['type'], 'agent': agent, 'seq': row['seq'], 'timeoutMs': request.get('timeout_ms')})
    compaction_events = [e for e in events if e['type'] == 'call' and e.get('purpose') == 'compaction']
    for call, event in zip([c for c in calls.values() if c['purpose'] == 'compaction'], compaction_events):
        call.update({'usage': event.get('usage'), 'stopReason': event.get('stopReason'), 'usageSource': 'host compaction_usage event'})
    # Running snapshots are counted only when printed/returned in the same REPL cell.
    # No claim about an unprinted value; no semantic classification of arbitrary Python.
    printed_running = []
    for row in trace:
        data = row.get('data', {})
        if row['type'] == 'repl_end':
            key = (data.get('agentId'), data.get('cellId'))
            code = codes.get(key, '')
            if 'collect(' in code:
                text = json.dumps(data.get('output', {}).get('details', {}))
                if 'running' in text:
                    printed_running.append({'agent': key[0], 'cell': key[1], 'seq': row['seq']})
    known = {'freshInput': 0, 'cacheRead': 0, 'cacheWrite': 0, 'inputTotal': 0, 'outputIncludingReasoning': 0}
    missing = []
    for call_id, call in calls.items():
        usage = call.get('usage')
        valid = isinstance(usage, dict) and all(isinstance(usage.get(k), (int, float)) for k in ['input', 'cacheRead', 'cacheWrite', 'output'])
        if valid and call.get('stopReason') in ['aborted', 'error'] and sum(usage.get(k, 0) for k in ['input', 'cacheRead', 'cacheWrite', 'output']) == 0:
            valid = False  # Pi initializes empty usage; not proof of zero consumption.
        call['usageKnown'] = valid
        metrics = agents.setdefault(call['agent'], {}).setdefault('knownTokens', dict.fromkeys(known, 0))
        agents[call['agent']]['callsStarted'] = agents[call['agent']].get('callsStarted', 0) + 1
        if valid:
            values = {'freshInput': usage['input'], 'cacheRead': usage['cacheRead'], 'cacheWrite': usage['cacheWrite'], 'inputTotal': usage['input'] + usage['cacheRead'] + usage['cacheWrite'], 'outputIncludingReasoning': usage['output']}
            for k, v in values.items():
                known[k] += v
                metrics[k] += v
        else:
            missing.append({'callId': call_id, 'agent': call['agent'], 'stopReason': call.get('stopReason'), 'reason': 'no usable final provider usage; zero defaults not counted'})
    for agent, data in agents.items():
        if 'durationMs' not in data:
            matching = [r for r in trace if r.get('data', {}).get('agentId') == agent]
            data['observedTraceSpanMs'] = (int(matching[-1]['monoNs']) - int(data['createdMonoNs'])) / 1e6 if matching and 'createdMonoNs' in data else None
            data['durationMs'] = None
            data['durationSource'] = 'final lifetime unavailable; observedTraceSpanMs is activity span, not lifetime' 
    compaction = trial.get('compactionUsage') or {}
    return {'campaign': str(campaign), 'trialId': execution['trialId'], 'folder': str(folder), 'grade': (trial.get('grade') or {}).get('status'),
            'executionStatus': execution['status'], 'agentDurationMs': execution['durationMs'], 'overheadMs': trial.get('overheadMs'),
            'graderDurationMs': trial['graderDurationMs'], 'knownTokens': known, 'usageComplete': not missing,
            'usageMissing': missing, 'callsStarted': len(calls), 'callEvents': len([e for e in events if e['type'] == 'call']),
            'agents': len(agents), 'perAgent': agents, 'calls': calls, 'controlRequests': controls,
            'printedRunningCollectCells': printed_running, 'printedRunningCollectCellCount': len(printed_running),
            'collectionCalls': sum(r['type'] in ['task.collect', 'task.wait', 'rlm.collect'] for r in controls), 'foregroundWaitCalls': sum(r['type'] == 'task.wait' for r in controls),
            'printedRunningCaveat': 'Cells displaying at least one running snapshot only; one cell can contain several collect calls/snapshots. Unprinted return values cannot be inferred.',
            'compaction': {'enabled': compaction.get('enabled'), 'summaryCalls': compaction.get('summaryCalls'), 'prepared': compaction.get('prepared'), 'status': compaction.get('finalStatus')},
            'declaredResultsByAgent': declared, 'taskResult': next((e.get('taskResult') for e in reversed(events) if e['type'] == 'result'), None),
            'systemPromptHashEncoding': 'SHA-256 of UTF-8 compact JSON system/developer message list, ensure_ascii=False',
            'observedProviderSettings': provider_settings, 'systemPromptsBySha256': system_prompts, 'initialUserOrContractByAgent': contracts,
            'promptHashes': json.loads((campaign / 'results.json').read_text())['promptHashes'],
            'traceSha256': hashlib.sha256((folder / 'local-trace.jsonl').read_bytes()).hexdigest(),
            'completeness': 'Known reported usage only; missing call usage makes totals a lower bound, never a full bill.'}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--campaign', action='append', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    output = Path(args.output)
    output.mkdir(mode=0o700, exist_ok=True)
    groups = []
    for name in args.campaign:
        campaign = Path(name)
        data = json.loads((campaign / 'results.json').read_text())
        trials = [analyze(campaign, t) for t in data['trials'] if t['kind'] == 'navigation' and t['execution']['adapter'] == 'local']
        medians = {k: median(t['knownTokens'][k] for t in trials) for k in trials[0]['knownTokens']} if trials else {}
        medians.update({k: median(t[k] for t in trials) for k in ['agentDurationMs', 'callsStarted', 'agents', 'printedRunningCollectCellCount', 'collectionCalls', 'foregroundWaitCalls']} if trials else {})
        groups.append({'campaign': name, 'trials': trials, 'medians': medians})
    (output / 'comparison.json').write_text(json.dumps(groups, ensure_ascii=False, indent=2) + '\n')
    lines = ['# Comparaison locale Black', '', '| Campagne / essai | AST | Frais | Cache lecture | Entrée connue | Sortie incl. raisonnement | Appels commencés | Agents | Appels collect/wait | Attentes task.wait | Cellules collect affichant running | Agent (s) | Usages absents |', '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
    for group in groups:
        for trial in group['trials']:
            k = trial['knownTokens']
            lines.append(f"| {Path(group['campaign']).name}/{Path(trial['folder']).name} | {trial['grade'] or 'non noté'} | {k['freshInput']} | {k['cacheRead']} | {k['inputTotal']} | {k['outputIncludingReasoning']} | {trial['callsStarted']} | {trial['agents']} | {trial['collectionCalls']} | {trial['foregroundWaitCalls']} | {trial['printedRunningCollectCellCount']} | {trial['agentDurationMs']/1000:.3f} | {len(trial['usageMissing'])} |")
        m = group['medians']
        if m and len(group['trials']) > 1:
            lines.append(f"| Médiane {Path(group['campaign']).name} | — | {m['freshInput']} | {m['cacheRead']} | {m['inputTotal']} | {m['outputIncludingReasoning']} | {m['callsStarted']} | {m['agents']} | {m['collectionCalls']} | {m['foregroundWaitCalls']} | {m['printedRunningCollectCellCount']} | {m['agentDurationMs']/1000:.3f} | — |")
    lines += ['', 'Totaux connus uniquement ; les appels sans usage final ne valent pas zéro. Le JSON conserve usages par agent, durées agent et overhead séparés, résultats déclarés, contrôles et hashes.', 'Les baselines sont historiques, avec cache fournisseur non garanti froid. Effet attribuable au paquet contrat + consignes + attente ; aucune causalité du DoD isolé ni gain de coût sur facture démontré.', 'Les cellules affichant running sont comptées une fois par cellule, même si plusieurs appels/snapshots y figurent. Le nombre d’appels collect/wait vient des host_request, indépendamment de leur affichage. Un état non affiché n’est pas inféré. Les durées hôte par agent ne sont disponibles qu’avec agent_settled ; les fenêtres d’activité observées restent distinctes et ne valent pas une durée de vie complète. Aucun agent_settled n’est disponible pour le préflight interrompu.']
    (output / 'comparison.md').write_text('\n'.join(lines) + '\n')
    print(json.dumps([{'campaign': g['campaign'], 'n': len(g['trials']), 'medians': g['medians']} for g in groups], ensure_ascii=False))


if __name__ == '__main__':
    main()

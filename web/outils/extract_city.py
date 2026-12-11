import json, re, sys
src, out = sys.argv[1], sys.argv[2]
ev = [json.loads(l) for l in open(src, encoding="utf-8")]
iso = lambda s: s  # ISO strings sort and parse in JS
t0 = next(e["at"] for e in ev if e["type"] == "turn_started")
from datetime import datetime
def ms(at): return round((datetime.fromisoformat(at.replace("Z", "+00:00")) - datetime.fromisoformat(t0.replace("Z", "+00:00"))).total_seconds() * 1000)
def clip(s, n): s = (s or "").strip(); return s if len(s) <= n else s[:n].rstrip() + "…"

agents, cells, calls, convo = {}, {}, [], []
order = []
def agent(aid):
    if aid not in agents:
        agents[aid] = {"id": aid, "name": "principal" if aid == "main" else aid, "parent": None, "objective": "", "start": None, "end": None, "status": "running", "result": "", "files": []}
        order.append(aid)
    return agents[aid]

def label(code):
    c = code
    names = re.findall(r"name\s*=\s*['\"]([\w-]+)['\"]", c)
    if re.search(r"task\.finish", c): return "remet son résultat"
    if names and re.search(r"task\.(spawn|run)", c): return "délègue à " + ", ".join(dict.fromkeys(names))
    if "task.wait" in c or "task.collect" in c: return "attend ses workers"
    if "importlib.reload" in c: return "recharge le module et vérifie"
    if "difflib" in c: return "calcule le diff"
    m = re.search(r"^\s*def (\w+)\(", c, re.M)
    if m: return "essaie " + m.group(1) + "()"
    m = re.search(r"bash\(\s*f?['\"]{1,3}([^'\"]+)", c)
    if m:
        if "<<" in m.group(1): return "bash · script Python"
        parts = [p.strip() for p in re.split(r"&&|;|\|", m.group(1)) if p.strip()]
        parts = [p for p in parts if not p.startswith(("echo", "cd ", "set ")) and p != "cd"] or parts
        cmd = parts[0].replace("2>&1", "").strip()
        if "unittest" in cmd: return "lance les tests"
        if cmd.startswith("python3 -c"): return "bash · vérification python3 -c"
        return "bash · " + clip(cmd, 40)
    if "unittest" in c: return "lance les tests"
    m = re.search(r"['\"]([\w./-]+\.(?:py|md|txt|json))['\"]", c)
    if m and ("write_text" in c or ("open(" in c and "'w'" in c)): return "écrit " + m.group(1).split("/")[-1]
    if m and ("read_text" in c or "open(" in c): return "lit " + m.group(1).split("/")[-1]
    if "open(" in c and ".read()" in c: return "lit un fichier"
    if "environment()" in c: return "lit l'environnement"
    for line in c.splitlines():
        s = line.strip()
        if s and not s.startswith(("import ", "from ", "#")) and not re.match(r"^\w+\s*=\s*(Path\(|['\"])", s): return clip(s, 40)
    return "prépare Python"

tool_code = {}
tool_len = {}
def full_len(x):
    """Longueur réelle d'un extrait : texte gardé + caractères masqués par le journal."""
    x = x or {}
    return max(len(x.get("text") or ""), int(x.get("redactedChars") or 0))
def defined(code):
    """Noms définis au niveau du module (affectations, boucles, def, class), lus avec le parseur Python.
    Déduits du code envoyé, pas observés dans l'interpréteur. Repli sur une expression régulière si le code est coupé."""
    import ast
    try:
        tree = compile(code, "<cell>", "exec", ast.PyCF_ONLY_AST | ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
    except SyntaxError:
        return []  # code coupé par le journal : on ne devine pas
    if tree is not None:
        out = []
        def add(n, k):
            if not n.startswith("_") and [n, k] not in out and [n, "v" if k == "f" else "f"] not in out: out.append([n, k])
        def targets(t):
            if isinstance(t, ast.Name): add(t.id, "v")
            elif isinstance(t, (ast.Tuple, ast.List)):
                for e in t.elts: targets(e)
        for node in tree.body:
            if isinstance(node, ast.Assign):
                for t in node.targets: targets(t)
            elif isinstance(node, (ast.AnnAssign, ast.AugAssign)): targets(node.target)
            elif isinstance(node, (ast.For, ast.AsyncFor)): targets(node.target)
            elif isinstance(node, (ast.With, ast.AsyncWith)):
                for it in node.items:
                    if it.optional_vars is not None: targets(it.optional_vars)
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)): add(node.name, "f")
        return out
    out = []
    for m in re.finditer(r"^(?:((?:[A-Za-z_]\w*\s*,\s*)*[A-Za-z_]\w*)\s*=(?!=)|(?:async\s+)?def\s+([A-Za-z_]\w*)|class\s+([A-Za-z_]\w*))", code, re.M):
        if m.group(1):
            for n in re.split(r"\s*,\s*", m.group(1)):
                if not n.startswith("_") and [n, "v"] not in out: out.append([n, "v"])
        else:
            n = m.group(2) or m.group(3)
            if not n.startswith("_") and [n, "f"] not in out: out.append([n, "f"])
    return out
for e in ev:
    t, a, d = e["type"], e.get("agentId"), e.get("data", {})
    at = ms(e["at"])
    if t == "agent_created":
        g = agent(a); g["start"] = max(at, 0); g["model"] = d.get("model")
    elif t == "worker_created":
        g = agent(a); g.update(parent=d.get("parentAgentId"), name=d.get("name") or a, model=d.get("model"), start=at, objective=clip(d.get("objective", {}).get("text"), 900), objLen=full_len(d.get("objective")))
    elif t == "user_message" and a == "main":
        convo.append({"t": at, "who": "vous", "text": clip(d["excerpt"]["text"], 600), "len": full_len(d.get("excerpt"))})
    elif t == "assistant_message" and a == "main" and d.get("excerpt", {}).get("text"):
        convo.append({"t": at, "who": "principal", "text": clip(d["excerpt"]["text"], 600)})
    elif t == "model_started":
        calls.append({"a": a, "s": at, "e": None, "id": d.get("callId")})
    elif t == "assistant_message":
        for c in reversed(calls):
            if c["a"] == a and c["e"] is None: c["e"] = at; c["stop"] = d.get("stopReason"); break
    elif t == "tool_started":
        tool_code[d["toolCallId"]] = d.get("code", {}).get("text", "")
        tool_len[d["toolCallId"]] = full_len(d.get("code"))
    elif t == "cell_started" and d.get("toolCallId"):
        code = tool_code.get(d["toolCallId"], "")
        cells[(a, d["cellId"])] = {"a": a, "id": d["cellId"], "s": at, "e": None, "status": "running", "label": label(code), "code": clip(code, 300), "len": tool_len.get(d["toolCallId"], len(code)), "vars": defined(code), "out": 0, "err": False, "last": at}
    elif t == "python_activity":
        c = cells.get((a, d.get("cellId")))
        if c: c["out"] += d.get("receivedChars", 0); c["last"] = at
    elif t == "python_error":
        c = cells.get((a, d.get("cellId")))
        if c: c["err"] = True
    elif t == "cell_finished":
        c = cells.get((a, d.get("cellId")))
        if c: c["e"] = at; c["status"] = d.get("status") or "ok"
    elif t == "task_finished":
        g = agent(a); raw = d.get("result", {}).get("text", "")
        m = re.search(r'"changed_files":\[([^\]]*)\]', raw)
        if m: g["files"] = re.findall(r'"([^"]+)"', m.group(1))
        m = re.search(r'"answer":"((?:[^"\\]|\\.)*)', raw)
        if m:
            try: ans = json.loads('"' + m.group(1).rstrip("\\") + '"')
            except Exception: ans = m.group(1)
            g["result"] = clip(ans, 900)
        elif g["files"]: g["result"] = "Fichiers modifiés : " + ", ".join(g["files"])
        else: g["result"] = clip(raw, 400)
    elif t == "agent_settled":
        g = agent(a); g["end"] = at; g["status"] = d.get("status")
    elif t == "session_cancelled":
        cancel = at
    elif t == "turn_settled" and a == "main":
        agents["main"]["end"] = at; agents["main"]["status"] = "cancelled"

end = max(ms(e["at"]) for e in ev)
for c in cells.values():
    if c["e"] is None: c["e"] = end; c["status"] = "interrupted"
for c in calls:
    if c["e"] is None: c["e"] = end; c["stop"] = "aborted"
data = {"session": ev[0]["sessionId"][:8], "date": t0[:10], "model": ev[0]["data"].get("model"), "end": end, "cancelAt": cancel,
        "agents": [agents[a] for a in order], "cells": sorted(cells.values(), key=lambda c: c["s"]), "calls": calls, "convo": convo}
json.dump(data, open(out, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("agents", len(data["agents"]), "cells", len(data["cells"]), "calls", len(data["calls"]), "bytes", len(json.dumps(data, ensure_ascii=False)))

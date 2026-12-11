import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { SessionEvent } from "./session-log.ts";

import type { Agent, Call, Cell, CityData, Definition, SharedRight, Usage } from "./city-types.ts";
export type { CityData } from "./city-types.ts";

const usageKeys = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const;

const text = (value: unknown) => typeof value === "string" ? value : undefined;
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const isRight = (value: unknown): value is SharedRight => value === "read" || value === "append" || value === "write";
const excerpt = (value: unknown) => text(fields(value).text) ?? "";
const names = (value: unknown) => Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
const counts = (value: unknown) => Object.fromEntries(Object.entries(fields(value)).filter((pair): pair is [string, number] => Number.isSafeInteger(pair[1])));
const length = (value: string) => [...value].length;
const excerptLength = (value: unknown) => Math.max(length(excerpt(value)), number(fields(value).redactedChars) ?? 0);
const trimEnd = (value: string) => value.replace(/[\p{White_Space}\u001c-\u001f]+$/u, "");
const trim = (value: string) => trimEnd(value.replace(/^[\p{White_Space}\u001c-\u001f]+/u, ""));
function clip(value: string, limit: number): string {
  const chars = [...trim(value)];
  return chars.length <= limit ? chars.join("") : trimEnd(chars.slice(0, limit).join("")) + "…";
}

function label(code: string): string {
  const names = [...code.matchAll(/name\s*=\s*['"]([\p{L}\p{N}_-]+)['"]/gu)].map(match => match[1]);
  if (code.includes("task.finish")) return "remet son résultat";
  if (names.length && /task\.(spawn|run)/.test(code)) return "délègue à " + [...new Set(names)].join(", ");
  if (code.includes("task.wait") || code.includes("task.collect")) return "attend ses workers";
  if (code.includes("importlib.reload")) return "recharge le module et vérifie";
  if (code.includes("difflib")) return "calcule le diff";
  const fn = /^\s*def ([\p{L}\p{N}_]+)\(/mu.exec(code);
  if (fn) return "essaie " + fn[1] + "()";
  const bash = /bash\(\s*f?['"]{1,3}([^'"]+)/.exec(code)?.[1];
  if (bash) {
    if (bash.includes("<<")) return "bash · script Python";
    const parts = bash.split(/&&|;|\|/).map(trim).filter(Boolean);
    const part = parts.find(part => !/^(?:echo|cd |set )|^cd$/.test(part)) ?? parts[0] ?? "";
    const command = trim(part.replaceAll("2>&1", ""));
    if (command.includes("unittest")) return "lance les tests";
    if (command.startsWith("python3 -c")) return "bash · vérification python3 -c";
    return "bash · " + clip(command, 40);
  }
  if (code.includes("unittest")) return "lance les tests";
  const file = /['"]([\p{L}\p{N}_./-]+\.(?:py|md|txt|json))['"]/u.exec(code)?.[1]?.split("/").at(-1);
  if (file && (code.includes("write_text") || code.includes("open(") && code.includes("'w'"))) return "écrit " + file;
  if (file && (code.includes("read_text") || code.includes("open("))) return "lit " + file;
  if (code.includes("open(") && code.includes(".read()")) return "lit un fichier";
  if (code.includes("environment()")) return "lit l'environnement";
  const line = code.split(/\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/u).map(trim)
    .find(line => line && !/^(?:import |from |#|[\p{L}\p{N}_]+\s*=\s*(?:Path\(|['"]))/u.test(line));
  return line ? clip(line, 40) : "prépare Python";
}

const identifier = /^[\p{XID_Start}_]\p{XID_Continue}*$/u;
const closes = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const closing = new Set(closes.values());
const compound = new Set(["if", "elif", "else", "try", "except", "finally", "while", "for", "with", "def", "class", "match", "case"]);
const augmented = new Set(["+=", "-=", "*=", "/=", "//=", "%=", "**=", "@=", "<<=", ">>=", "&=", "|=", "^="]);

/** Découpe un extrait Python en lignes logiques de niveau module, sans l'exécuter. */
function moduleLines(code: string): string[][] {
  const token = /#[^\r\n]*|('''|""")(?:\\[\s\S]|(?!\1)[^\\])*\1|(?!'''|""")(['"])(?:\\(?:\r\n|[\s\S])|(?!\2)[^\\\r\n])*\2|\\(?:\r\n|[\r\n])|\r\n|[\r\n]|[ \t\f]+|[\p{XID_Start}_]\p{XID_Continue}*|(?:\*\*|\/\/|<<|>>|[+*/%@<>=!&|^-])=|:=|./suy;
  const lines: string[][] = [], brackets: string[] = [];
  let line: string[] = [], start = true, indented = false;
  while (token.lastIndex < code.length) {
    const part = token.exec(code)?.[0];
    if (!part || part === "'" || part === '"' || part === "\\") return [];
    if (part.startsWith("#") || part.startsWith("\\")) continue;
    if (/^[ \t\f]/.test(part)) {
      if (start) indented = part.split("\f").at(-1) !== "";
      continue;
    }
    if (part.startsWith("\n") || part.startsWith("\r")) {
      if (brackets.length) continue;
      if (!indented && line.length) lines.push(line);
      line = []; start = true; indented = false;
      continue;
    }
    start = false;
    const close = closes.get(part);
    if (close) brackets.push(close);
    if (closing.has(part) && brackets.pop() !== part) return [];
    line.push(part);
  }
  if (brackets.length) return [];
  if (!indented && line.length) lines.push(line);
  return lines;
}

/** Positions hors parenthèses, crochets et accolades. */
function outer(tokens: string[]): number[] {
  const indices: number[] = [];
  let depth = 0;
  for (const [i, token] of tokens.entries()) {
    if (closing.has(token)) depth--;
    else if (!depth) indices.push(i);
    if (closes.has(token)) depth++;
  }
  return indices;
}

function splitAt(tokens: string[], positions: number[]): string[][] {
  let start = 0;
  return [...positions, tokens.length].map(end => {
    const part = tokens.slice(start, end);
    start = end + 1;
    return part;
  });
}

function targetNames(tokens: string[]): string[] {
  const indices = outer(tokens);
  const commas = indices.filter(i => tokens[i] === ",");
  if (commas.length) return splitAt(tokens, commas).flatMap(targetNames);
  const first = tokens[0];
  if (tokens.length === 1 && first && identifier.test(first)) return [first.normalize("NFKC")];
  if (indices.length === 1 && (first === "(" || first === "[") && tokens.at(-1) === closes.get(first)) return targetNames(tokens.slice(1, -1));
  return [];
}

function defined(code: string): Definition[] {
  const names = new Map<string, Definition[1]>();
  const add = (name: string, kind: Definition[1]) => { if (!name.startsWith("_") && !names.has(name)) names.set(name, kind); };
  for (const line of moduleLines(code)) {
    const head = line[0] === "async" ? line.slice(1) : line;
    const first = head[0]!;
    const indices = outer(head);
    const colon = indices.find(i => head[i] === ":");
    if (compound.has(first) && colon !== undefined && !((first === "match" || first === "case") && colon === 1)) {
      if ((first === "def" || first === "class") && head[1]) add(head[1].normalize("NFKC"), "f");
      if (first === "for") {
        const end = indices.find(i => head[i] === "in");
        if (end !== undefined) for (const name of targetNames(head.slice(1, end))) add(name, "v");
      }
      if (first === "with") {
        let items = head.slice(1, colon);
        if (items[0] === "(" && outer(items).length === 1) items = items.slice(1, -1);
        const parts = splitAt(items, outer(items).filter(i => items[i] === ","));
        for (const part of parts) {
          const as = outer(part).find(i => part[i] === "as");
          if (as !== undefined) for (const name of targetNames(part.slice(as + 1))) add(name, "v");
        }
      }
      continue;
    }
    for (const statement of splitAt(line, outer(line).filter(i => line[i] === ";"))) {
      const positions = outer(statement);
      const lambda = positions.find(i => statement[i] === "lambda") ?? statement.length;
      const assignment = positions.filter(i => i < lambda && statement[i] === "=");
      const typed = positions.find(i => statement[i] === ":" || augmented.has(statement[i]!));
      const targets = typed !== undefined && typed < (assignment[0] ?? lambda)
        ? [statement.slice(0, typed)] : splitAt(statement, assignment).slice(0, -1);
      for (const target of targets) for (const name of targetNames(target)) add(name, "v");
    }
  }
  return [...names];
}

function handIn(agent: Agent, raw: string): void {
  const files = /"changed_files":\[([^\]]*)\]/.exec(raw)?.[1];
  if (files !== undefined) agent.files = [...files.matchAll(/"([^"]+)"/g)].map(match => match[1]!);
  const answer = /"answer":"((?:[^"\\]|\\[^\n])*)/.exec(raw)?.[1];
  if (answer !== undefined) {
    let decoded = answer;
    try { decoded = JSON.parse('"' + answer.replace(/\\+$/, "") + '"'); } catch { /* Extrait éventuellement tronqué. */ }
    agent.result = clip(decoded, 900);
  } else {
    agent.result = agent.files.length ? "Fichiers modifiés : " + agent.files.join(", ") : clip(raw, 400);
  }
}

function responseUsage(value: unknown): Usage | undefined {
  const source = fields(value), usage: Usage = {};
  for (const key of usageKeys) {
    const count = number(source[key]);
    if (count !== undefined) usage[key] = count;
  }
  if (!Object.keys(usage).length) return;
  const cost = fields(source.cost), total = number(cost.total);
  if (total !== undefined && typeof cost.totalFromProvider === "boolean") usage.cost = { total, totalFromProvider: cost.totalFromProvider };
  return usage;
}

function sumUsage(total: Usage | undefined, usage: Usage): Usage {
  if (!total) return usage;
  for (const key of usageKeys) if (usage[key] !== undefined) total[key] = (total[key] ?? 0) + usage[key];
  if (total.cost && usage.cost) {
    total.cost.total += usage.cost.total;
    total.cost.totalFromProvider &&= usage.cost.totalFromProvider;
  } else delete total.cost;
  return total;
}

// Les événements reconnus sans projection comptent encore dans la durée de la session.
const eventTypes = new Set([
  "session_started", "session_cancelled", "session_error", "session_finished", "turn_started", "turn_settled",
  "agent_created", "agent_configured", "agent_settled", "worker_created", "user_message", "assistant_message", "model_started",
  "tool_started", "tool_finished", "tool_error", "cell_started", "cell_finished", "cell_error", "python_activity", "python_error",
  "task_finished", "checkpoint_created", "shared_commit", "team_message_sent", "team_message_delivered",
]);
const knownEvent = (event: SessionEvent) => eventTypes.has(event.type)
  || event.type === "worker_variables" && (Array.isArray(event.data.names) || event.data.unavailable === true);
function enriched(event: SessionEvent): boolean {
  const { type, data } = event;
  return type === "checkpoint_created" || type === "shared_commit" || type === "model_started" && "purpose" in data
    || type === "assistant_message" && ("usage" in data || "callId" in data)
    || type === "worker_created" && ["kind", "base", "access", "depth"].some(key => key in data);
}

export function cityData(events: readonly SessionEvent[]): CityData {
  const known = events.filter(knownEvent);
  const first = known.find(event => event.type === "session_started") ?? known[0];
  if (!first) throw new Error("Le journal ne contient aucun événement de session reconnu.");
  const origin = known.find(event => event.type === "turn_started")?.at ?? first.at;
  const t0 = Date.parse(origin), elapsed = (event: SessionEvent) => Date.parse(event.at) - t0;
  const end = known.reduce((end, event) => Math.max(end, elapsed(event)), 0);
  const cancelled = known.findLast(event => event.type === "session_cancelled");
  const cancelAt = cancelled ? elapsed(cancelled) : null;
  const modern = known.some(enriched);
  const agents = new Map<string, Agent>(), cells = new Map<string, Cell>(), calls: Call[] = [], legacyCalls: Call[] = [];
  const tools = new Map<string, { code: string; len: number }>();
  const usageByAgent = new Map<string, Usage>(), callsByAgent = new Map<string, number>();
  const convo: CityData["convo"] = [], checkpoints: NonNullable<CityData["checkpoints"]> = [], shared: NonNullable<CityData["shared"]> = [];
  const messages: NonNullable<CityData["messages"]> = [];
  let window: number | undefined;
  const agent = (id: string) => {
    let record = agents.get(id);
    if (!record) {
      record = { id, name: id === "main" ? "principal" : id, parent: null, objective: "", start: null, end: null, status: "running", result: "", files: [] };
      agents.set(id, record);
    }
    return record;
  };
  for (const event of known) {
    const { type, agentId: a, data: d } = event;
    if (a === undefined) continue;
    const t = elapsed(event), cellId = text(d.cellId), toolId = text(d.toolCallId);
    const cellKey = JSON.stringify([a, cellId]), toolKey = modern ? JSON.stringify([a, toolId]) : toolId;
    const cell = cellId === undefined ? undefined : cells.get(cellKey);
    switch (type) {
      case "agent_created": {
        const record = agent(a);
        record.start = Math.max(t, 0); record.model = text(d.model) ?? null;
        break;
      }
      case "agent_configured": {
        const contextWindow = number(d.contextWindow);
        if (a === "main" && contextWindow !== undefined && contextWindow > 0) window = contextWindow;
        break;
      }
      case "worker_created": {
        const record = agent(a);
        Object.assign(record, { parent: text(d.parentAgentId) ?? null, name: text(d.name) || a, model: text(d.model) ?? null,
          start: t, objective: clip(excerpt(d.objective), 900), objLen: excerptLength(d.objective) });
        if (d.kind === "spawn" || d.kind === "fork") record.kind = d.kind;
        if (typeof d.base === "string") record.base = d.base;
        if (typeof d.depth === "number") record.depth = d.depth;
        if (d.access !== undefined) record.access = Object.fromEntries(Object.entries(fields(d.access)).filter((pair): pair is [string, SharedRight] => isRight(pair[1])));
        const brief = text(fields(d.teamBrief).text);
        if (brief !== undefined) record.teamBrief = brief;
        break;
      }
      case "worker_variables": {
        const record = agent(a);
        if (Array.isArray(d.names)) record.variables = names(d.names);
        if (d.unavailable === true) record.variablesUnavailable = true;
        break;
      }
      case "team_message_sent": {
        const seq = number(d.seq), from = text(d.from), to = text(d.to);
        if (seq !== undefined && from !== undefined && to !== undefined) messages.push({ seq, t, from, to, text: excerpt(d.message), delivered: null });
        break;
      }
      case "team_message_delivered": {
        const message = messages.find(message => message.seq === d.seq && message.to === d.to);
        if (message && message.delivered === null) message.delivered = t;
        break;
      }
      case "user_message":
        if (a === "main") convo.push({ t, who: "vous", text: clip(excerpt(d.excerpt), 600), len: excerptLength(d.excerpt) });
        break;
      case "assistant_message": {
        const reply = excerpt(d.excerpt), callId = text(d.callId);
        if (a === "main" && reply) convo.push({ t, who: "principal", text: clip(reply, 600) });
        const usage = responseUsage(d.usage);
        // L'extracteur historique réservait les réponses textuelles du principal à la conversation.
        const call = callId !== undefined ? calls.findLast(call => call.a === a && call.id === callId && call.e === null)
          : a === "main" && reply && !usage ? undefined : legacyCalls.findLast(call => call.a === a && call.e === null);
        if (call) {
          call.e = t; call.stop = text(d.stopReason) ?? null;
          const { input, output, cacheRead, cacheWrite, cost } = usage ?? {};
          if (input !== undefined && output !== undefined && cacheRead !== undefined && cacheWrite !== undefined) {
            call.u = { input, output, cacheRead, cacheWrite, ...(cost ? { cost: { ...cost } } : {}) };
          }
        }
        if (usage) usageByAgent.set(a, sumUsage(usageByAgent.get(a), usage));
        break;
      }
      case "model_started": {
        const call = { a, s: t, e: null, id: text(d.callId) ?? null, stop: null };
        calls.push(call);
        if (d.purpose === undefined) legacyCalls.push(call);
        callsByAgent.set(a, (callsByAgent.get(a) ?? 0) + 1);
        break;
      }
      case "tool_started":
        if (toolKey !== undefined) tools.set(toolKey, { code: excerpt(d.code), len: excerptLength(d.code) });
        break;
      case "cell_started":
        if (cellId !== undefined && toolId && toolKey !== undefined) {
          const { code, len } = tools.get(toolKey) ?? { code: "", len: 0 };
          cells.set(cellKey, { a, id: cellId, s: t, e: null, status: "running", label: label(code), code: clip(code, 300),
            len, vars: defined(code), out: 0, err: false, last: t });
        }
        break;
      case "python_activity":
        if (cell) { cell.out += number(d.receivedChars) ?? 0; cell.last = t; }
        break;
      case "python_error":
        if (cell) cell.err = true;
        break;
      case "cell_finished":
        if (cell) { cell.e = t; cell.status = text(d.status) || "ok"; }
        break;
      case "task_finished":
        handIn(agent(a), excerpt(d.result));
        break;
      case "agent_settled": {
        const record = agent(a);
        // En mode ponctuel, le statut générique de fermeture suit le statut du dernier tour.
        if (!(modern && a === "main" && d.status === "settled" && record.end !== null)) record.status = text(d.status) ?? null;
        record.end = t;
        break;
      }
      case "turn_settled":
        if (a === "main") {
          const record = agent(a);
          record.end = t; record.status = cancelAt !== null ? "cancelled" : text(d.resultStatus) ?? "done";
        }
        break;
      case "checkpoint_created":
        if (typeof d.name === "string") checkpoints.push({ t, agent: a, name: d.name });
        break;
      case "shared_commit": {
        shared.push({ t, agent: a, spaces: names(d.spaces), versions: counts(d.versions),
          ...(cellId !== undefined ? { cell: cellId } : {}), ...(d.bytes !== undefined ? { bytes: counts(d.bytes) } : {}) });
        break;
      }
    }
  }
  for (const record of agents.values()) {
    const usage = usageByAgent.get(record.id);
    if (usage) record.usage = usage;
    if (modern) record.calls = callsByAgent.get(record.id) ?? 0;
  }
  return {
    session: first.sessionId.slice(0, 8), date: origin.slice(0, 10), model: text(first.data.model) ?? null, end, cancelAt,
    agents: [...agents.values()],
    cells: [...cells.values()].sort((a, b) => a.s - b.s).map(cell => ({ ...cell, e: cell.e ?? end, status: cell.e === null ? "interrupted" : cell.status })),
    calls: calls.map(call => ({ ...call, e: call.e ?? end, stop: call.e === null ? "aborted" : call.stop })),
    convo, ...(checkpoints.length ? { checkpoints } : {}), ...(shared.length ? { shared } : {}),
    ...(messages.length ? { messages } : {}), ...(window !== undefined ? { window, windowSource: "journal" } : {}),
  };
}

export async function readSessionEvents(input: string): Promise<SessionEvent[]> {
  let journal: string;
  try {
    const path = (await stat(input)).isDirectory() ? join(input, "events.jsonl") : input;
    journal = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const message = code === "ENOENT" || code === "ENOTDIR" ? "Session introuvable" : "Lecture du journal impossible";
    throw new Error(message + " : " + input, { cause: error });
  }
  const lines = journal.split("\n");
  return lines.flatMap((line, i) => {
    if (!line.trim()) return [];
    try { return [JSON.parse(line) as SessionEvent]; }
    catch (error) {
      // Une session en cours peut avoir une dernière ligne encore partielle.
      if (i === lines.length - 1) return [];
      throw new Error("Ligne " + (i + 1) + " du journal invalide : " + input, { cause: error });
    }
  });
}

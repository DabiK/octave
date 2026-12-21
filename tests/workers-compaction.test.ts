import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { contentText, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { interactiveCompaction } from "../src/cli-options.ts";
import { contextSize, messageGroups } from "../src/compaction/context.ts";
import { localKernel } from "../src/infra/local-kernel.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession, FORK_NOTICE } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";

/**
 * Un enfant (worker, fork, worker gardé) qui remplit sa fenêtre doit compacter puis finir avec son Python.
 * Le fournisseur simulé refuse vraiment toute requête plus grande que la fenêtre, comme les vrais.
 */
const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test-only" });
const selector = "opencode-go/deepseek-v4.1-flash";
const limits = { timeout: 30_000 };
const WINDOW = 16_000;
const SUMMARY = "SYNTHÈSE-ENFANT : les étapes déjà faites sont dans la liste Python acquis.";
const MISSION = "Mission d'origine, à garder mot pour mot :\n  1. empiler chaque étape dans `acquis` ;\n  2. ne jamais toucher à « prod » (réf. ZX-81/ß).";
const FOLLOW_UP = "Suite demandée, à garder mot pour mot : continue la même liste, réf. QL-128.";
const CORRECTIONS = ["Première correction, à garder mot pour mot : réf. B2.", "Seconde correction, à garder mot pour mot : finis à l'étape prévue, réf. C5."];

type Model = Parameters<StreamFn>[0];
interface Call { agentId: string; purpose: string; context: TranscriptContext; refused: boolean }

function emit(message: AssistantMessage) {
  const events = createAssistantMessageEventStream();
  if (message.stopReason === "error") events.push({ type: "error", reason: "error", error: message });
  else events.push({ type: "done", reason: message.stopReason as "stop" | "toolUse", message });
  events.end();
  return events;
}
function reply(model: Model, code?: string, text = "fin", error?: string) {
  const id = `appel-${Math.random().toString(36).slice(2)}`;
  return emit({ role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    content: error ? [] : code === undefined ? [{ type: "text", text }] : [{ type: "toolCall", id, name: "python_repl", arguments: { code } }],
    stopReason: error ? "error" : code === undefined ? "stop" : "toolUse", ...(error ? { errorMessage: error } : {}),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
}
/** Une étape de travail : elle avance l'état Python et rend environ 4 000 jetons. */
const step = (n: number, chars = 16_000) => `acquis = [*globals().get('acquis', []), ${n}]\nprint('SORTIE-${n}-' + 'x' * ${chars})`;
const finish = "await task.finish(dict(status='done', artifact=acquis, checks=[], remaining=[]))";
const outcome = (name: string) => `${name} = dict(status=r.status, artifact=r.get('artifact'), error=r.get('error'))`;
const users = (context: TranscriptContext) => context.messages.flatMap(message => message.role === "user" ? [contentText(message.content, "")] : []);

type Script = (call: Call & { model: Model; rank: number }) => ReturnType<StreamFn>;
async function start(t: TestContext, script: Script, options: SessionOptions = {}, transport?: { stream: StreamFn; model: Partial<Model> }) {
  const directory = mkdtempSync(join(tmpdir(), "octave-workers-compaction-"));
  const calls: Call[] = [], events: { type: string; [key: string]: unknown }[] = [];
  const agents = new Map<string, Parameters<NonNullable<SessionOptions["onAgent"]>>[0]>();
  let current = { agentId: "main", purpose: "agent" };
  // Le parent attend ses enfants : un seul agent appelle le modèle à la fois, et `model_input` précède son envoi.
  const simulated: StreamFn = (model, context, streamOptions) => {
    const call: Call = { ...current, context: structuredClone(context), refused: false };
    calls.push(call);
    if (transport) return transport.stream(model, context, streamOptions);
    const tokens = contextSize(context.messages).estimatedTokens;
    if (tokens > WINDOW) {
      call.refused = true;
      return reply(model, undefined, "", `400 This model's maximum context length is ${WINDOW} tokens. However, your messages resulted in ${tokens} tokens.`);
    }
    if (call.purpose === "compaction") return reply(model, undefined, SUMMARY);
    const rank = calls.filter(c => c.agentId === call.agentId && c.purpose === "agent" && !c.refused).length;
    return script({ ...call, model, rank });
  };
  const access = { ...catalog, stream: simulated,
    resolve: (...args: Parameters<typeof catalog.resolve>) => ({ ...catalog.resolve(...args), contextWindow: WINDOW, ...transport?.model }) as Model };
  const session = await AgentSession.start(access, selector, undefined, { resourceDiscovery: "none", replDisplayChars: 32_768,
    compaction: interactiveCompaction(true, directory, "on", {}), ...options,
    onAgent: (agent, id) => { agents.set(id, agent); },
    onTrace(event) {
      events.push(event);
      if (event.type === "model_input") current = { agentId: String(event.agentId), purpose: String(event.purpose) };
    } });
  t.after(async () => { await session.close(); rmSync(directory, { recursive: true, force: true }); });
  /** Variables laissées par la cellule du parent, puis ce que l'enfant a vu après sa synthèse. */
  const read = async (name: string) => {
    const cell = await session.runtime.execute(`import json\nprint(json.dumps(${name}, default=str))`);
    assert.equal(cell.status, "ok", cell.error?.evalue);
    return JSON.parse(cell.stdout) as { status: string; artifact: unknown; error: string | null };
  };
  const compacted = (id: string) => calls.filter(c => c.agentId === id && c.purpose === "agent" && JSON.stringify(c.context.messages).includes("SYNTHÈSE-ENFANT"));
  return { session, calls, events, agents, read, compacted };
}
type Started = Awaited<ReturnType<typeof start>>;

/** Contrat commun, une fois la remise obtenue : la mission reste entière, rien ne renvoie vers une façade absente. */
function checkChild({ session, calls, events, compacted }: Started, id: string, verbatim: string[], trigger = "net") {
  const after = compacted(id);
  assert.ok(after.length, "aucun appel de l'enfant ne porte la synthèse");
  for (const { context } of after) {
    for (const text of verbatim) assert.ok(users(context).includes(text), `texte perdu après la synthèse : ${text}`);
    assert.ok(messageGroups(context.messages, () => ({ id: "test", digest: "" })).every(group => group.closed), "appel d'outil sans résultat");
    assert.match(JSON.stringify(context.messages), /python-state snapshot.*acquis/, "les noms Python de l'enfant accompagnent la synthèse");
  }
  // L'invitation à compacter cite `compaction.compact`, que l'enfant n'a pas.
  for (const call of calls.filter(c => c.agentId === id)) {
    assert.ok(!JSON.stringify(call.context.messages.filter(message => message.role !== "system")).includes("[Context] "), "invitation inutilisable par l'enfant");
  }
  const finished = events.filter(event => event.type === "compaction_finished");
  assert.ok(finished.length > 0);
  assert.deepEqual([...new Set(finished.map(event => event.agentId))], [id], "chaque événement nomme l'enfant compacté");
  assert.equal(finished[0]!.trigger, trigger);
  // Le principal n'a rien compacté, et son archive ne reçoit pas les messages de l'enfant.
  assert.equal(session.compaction!.status().current, null);
  assert.doesNotMatch(JSON.stringify(session.compaction!.archive.list()), /SORTIE-1-x/);
}

for (const [label, options] of [["local", {}], ["lancé par un bac à sable", { childKernel: { start: launch => localKernel.start(launch) } }]] as [string, SessionOptions][]) {
  test(`un worker ${label} qui remplit sa fenêtre compacte et finit avec son Python`, limits, async t => {
    const h = await start(t, ({ agentId, model, rank }) => {
      if (agentId === "main") return rank === 1 ? reply(model, `r = await task.run(${JSON.stringify(MISSION)})\n${outcome("bilan")}`) : reply(model);
      return reply(model, rank <= 5 ? step(rank) : finish);
    }, options);
    await h.session.runTurn("Délègue.");
    assert.deepEqual(await h.read("bilan"), { status: "done", artifact: [1, 2, 3, 4, 5], error: null });
    assert.equal(h.calls.filter(call => call.refused).length, 0, "le seuil automatique agit avant le refus du fournisseur");
    checkChild(h, "child:1", [MISSION]);
  });
}

test("un fork qui remplit sa fenêtre compacte, garde sa mission et sait toujours qu'il est une branche", limits, async t => {
  const request = "Demande du parent, distincte de la mission de la branche.";
  const h = await start(t, ({ agentId, model, rank }) => {
    if (agentId === "main") {
      if (rank === 1) return reply(model, "acquis = [0]");
      return rank === 2 ? reply(model, `r = await task.wait(await task.fork(${JSON.stringify(MISSION)}))\n${outcome("bilan")}`) : reply(model);
    }
    return reply(model, rank <= 5 ? step(rank) : finish);
  });
  await h.session.runTurn(request);
  assert.deepEqual(await h.read("bilan"), { status: "done", artifact: [0, 1, 2, 3, 4, 5], error: null });
  assert.deepEqual(await h.read("acquis"), [0], "la branche travaille sur sa copie");
  checkChild(h, "child:1", [MISSION]);
  for (const { context } of h.compacted("child:1")) assert.ok(JSON.stringify(context.messages).includes(JSON.stringify(FORK_NOTICE).slice(1, -1)), "sans cet avis, la branche se prend pour le principal");
});

test("un worker gardé compacte pendant une suite sans perdre l'état, la suite ni ses corrections", limits, async t => {
  const h = await start(t, async ({ agentId, model, rank }) => {
    if (agentId === "main") return rank > 1 ? reply(model) : reply(model, [
      "import asyncio",
      `h = await task.spawn(${JSON.stringify(MISSION)}, keep=True)`,
      "r = await task.wait(h)", outcome("premier"),
      `await task.follow_up(h, ${JSON.stringify(FOLLOW_UP)})`,
      "for _ in range(500):",
      `    try: await task.steer(h, ${JSON.stringify(CORRECTIONS[0])}); break`,
      "    except Exception: await asyncio.sleep(0.01)",
      `await task.steer(h, ${JSON.stringify(CORRECTIONS[1])})`, "print('CORRIGÉ', flush=True)",
      "r = await task.wait(h)", outcome("second"),
    ].join("\n"));
    if (rank <= 2) return reply(model, rank === 1 ? step(1) : finish);
    // Une correction n'est acceptée que pendant l'appel : attendre les deux rend l'ordre certain.
    const sent = () => h.events.some(({ type, event }) => type === "runtime_event" && (event as { event: string }).event === "stdout" && String((event as { text?: string }).text).includes("CORRIGÉ"));
    if (rank === 3) for (let i = 0; i < 500 && !sent(); i++) await delay(10);
    return reply(model, rank <= 7 ? step(rank - 1) : finish);
  });
  await h.session.runTurn("Délègue puis poursuis.");
  assert.deepEqual(await h.read("premier"), { status: "done", artifact: [1], error: null });
  assert.deepEqual(await h.read("second"), { status: "done", artifact: [1, 2, 3, 4, 5, 6], error: null });
  checkChild(h, "child:1", [MISSION, FOLLOW_UP, ...CORRECTIONS]);
});

test("la synthèse ne prend pas le dernier appel permis à un worker", limits, async t => {
  const h = await start(t, ({ agentId, model, rank }) => {
    if (agentId === "main") return rank === 1 ? reply(model, `r = await task.run(${JSON.stringify(MISSION)})\n${outcome("bilan")}`) : reply(model);
    return reply(model, rank <= 3 ? step(rank, 14_500) : finish);
  }, { maxModelCalls: 4 });
  await h.session.runTurn("Délègue.");
  const last = h.calls.findLast(call => call.agentId === "child:1")!;
  assert.ok(contextSize(last.context.messages).estimatedTokens > WINDOW * 0.85, "le dernier appel dépasse bien le seuil");
  assert.deepEqual(await h.read("bilan"), { status: "done", artifact: [1, 2, 3], error: null });
});

test("un refus HTTP du fournisseur pour contexte trop long se récupère chez un worker", limits, async t => {
  // Vrai transport, vraie forme d'erreur : la fenêtre annoncée (200 000) ne prévient pas, seul le serveur refuse.
  const limit = 60_000, seen = { refused: 0, summaries: 0, worker: 0, main: 0 };
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (body.length > limit) {
      seen.refused++;
      response.writeHead(400, { "content-type": "application/json" });
      return response.end(JSON.stringify({ error: { message: `This model's maximum context length is 16000 tokens. However, you requested ${Math.ceil(body.length / 4)} tokens. Please reduce the length of the messages.`,
        type: "invalid_request_error", param: "messages", code: "context_length_exceeded" } }));
    }
    const call = h.calls.at(-1)!;
    let code: string | undefined, text = "fin";
    if (call.purpose === "compaction") { seen.summaries++; text = SUMMARY; }
    else if (call.agentId === "main") { if (++seen.main === 1) code = `r = await task.run(${JSON.stringify(MISSION)})\n${outcome("bilan")}`; }
    else code = ++seen.worker === 1 ? `${step(1)}\nprint('y' * 15000)` : seen.worker === 2 ? step(2) : finish;
    const delta = code === undefined ? { content: text } : { tool_calls: [{ index: 0, id: `appel-${h.calls.length}`, type: "function", function: { name: "python_repl", arguments: JSON.stringify({ code }) } }] };
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (choice: object, usage?: object) => response.write(`data: ${JSON.stringify({ id: "r", object: "chat.completion.chunk", created: 0, model: "m", choices: [choice], ...(usage ? { usage } : {}) })}\n\n`);
    chunk({ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null });
    chunk({ index: 0, delta: {}, finish_reason: code === undefined ? "stop" : "tool_calls" }, { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 });
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const h: Started = await start(t, () => assert.fail("transport réel attendu"), {},
    { stream: catalog.stream, model: { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, contextWindow: 200_000 } });
  await h.session.runTurn("Délègue.");
  assert.ok(seen.refused > 0, "le serveur a bien refusé une requête");
  assert.deepEqual(await h.read("bilan"), { status: "done", artifact: [1, 2], error: null });
  checkChild(h, "child:1", [MISSION], "overflow");
  assert.ok(seen.summaries > 0);
});

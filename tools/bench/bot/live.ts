import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { Inbound } from "../../../src/bot/inbound.ts";
import { Memory } from "../../../src/bot/memory.ts";
import { Outbox } from "../../../src/bot/outbox.ts";
import { BotRuntime } from "../../../src/bot/runtime.ts";
import { BotStore, DEFAULT_SETTINGS } from "../../../src/bot/store.ts";
import { createModelAuth, hasModelAuth, modelAuthDirectory } from "../../../src/model-auth.ts";
import { createModelAccess } from "../../../src/models.ts";
import { AgentSession } from "../../../src/session.ts";
import { eventPrompt } from "../../../src/session-events.ts";
import { SessionLog } from "../../../src/session-log.ts";
import { loadResume } from "../../../src/session-resume.ts";
import { cases, decision, due, models } from "./cases.ts";

const [flag, mode, selected] = process.argv.slice(2);
const chosen = models.filter(name => name === selected);
assert.equal(chosen.length, 1, `Choose one of ${models.join(", ")}`);
if (flag !== "--live" || !["pilot", "run"].includes(mode!)) throw Error("Use --live pilot or --live run (ChatGPT subscription)");
assert(hasModelAuth(modelAuthDirectory()), "Octave OAuth required");
const access = createModelAccess({}, { ...await createModelAuth(undefined, undefined, { oauthOnly: true }), retry: { maxRetries: 0 } });
await access.initialize(AbortSignal.timeout(10000));
for (const name of chosen) access.resolve(name, { requireAuth: true });

async function replay(model: string, { id, prompt }: typeof cases[number], rep: number) {
  const started = Date.now(), cwd = mkdtempSync("/tmp/replay-"), directory = join(cwd, "bot"), root = join(cwd, "sessions");
  let clock = Date.parse("2027-01-01T10:00Z"), compacted = 0, resumed = false, calls = 0, limited = false;
  const now = () => clock, store = new BotStore(directory, { create: true, now });
  const inbound = new Inbound(store), memory = new Memory(store), out = new Outbox(store);
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  const tools: string[] = [], deliveries: { at: string; text: string }[] = [], events: string[] = [];
  const stream: StreamFn = async (m, context, options) => {
    assert(++calls <= 15 && `${m.provider}/${m.id}` === model);
    const encoded = JSON.stringify(context.messages).replaceAll(process.cwd(), "/tmp/octave").replaceAll(`/private${cwd}`, "/tmp/replay").replaceAll(cwd, "/tmp/replay")
      .replace(/\\"current_date\\":\\"[0-9-]+\\"/g, '\\"current_date\\":\\"2027-01-01\\"');
    if (encoded.includes("/Users/")) { console.error("Local path filtered: stopping"); throw Error("Unexpected local path"); }
    const response = await access.stream(m, { ...context, messages: JSON.parse(encoded) },
      { ...options, maxRetries: 0, maxTokens: Math.min(1024, options?.maxTokens ?? 1024) });
    void response.result().then(message => {
      if (message.stopReason === "error") console.error("Provider failed at call", calls);
      for (const key of Object.keys(usage) as (keyof typeof usage)[]) usage[key] += message.usage[key];
    });
    return response;
  };
  let current: AgentSession | undefined, log: SessionLog | undefined;
  async function start(previous?: string) {
    const resume = previous ? await loadResume(root, cwd, previous) : undefined;
    log = new SessionLog({ root, cwd, model, mode: "chat", environment: {}, subagents: "disabled", resumedFrom: previous });
    const session = current = await AgentSession.start({ ...access, stream }, model, undefined, {
      cwd, now, resourceDiscovery: "none", discovery: false, subagents: "disabled", advisor: "off", effort: "low",
      maxModelCalls: 5, modelRetry: { enabled: false, maxRetries: 0, baseDelayMs: 1 },
      compaction: { directory: log.directory, objective: "Conversation", keepRecentTokens: 150 },
      resume, resumeSave: { directory: log.directory, sessionId: log.identity.sessionId },
      extension: new BotRuntime(directory, { now, mask: text => log!.mask(text), report: () => {} }),
      onAgent: log.onAgent, onTrace(event) {
        if (event.type === "compaction_finished") compacted++;
        if (event.type === "compaction_refused") console.error("Compaction refused:", event.reason);
        log!.onTrace(event);
      },
    });
    resumed = !!resume;
    session.events!.connect(() => {});
    const [tool] = session.agent.state.tools;
    assert(tool?.name === "python_repl" && session.agent.state.tools.length === 1);
    const execute = tool.execute.bind(tool);
    tool.execute = (...args) => {
      const check = spawnSync(resolve(".venv/bin/python"), ["-I", "-B", fileURLToPath(new URL("gate.py", import.meta.url))],
        { input: args[1].code, encoding: "utf8", env: {}, timeout: 2000 });
      if (check.status !== 0) { tools.push("blocked"); throw Error("Replay allows simple bot calls only."); }
      tools.push(...check.stdout.split("\n").filter(Boolean));
      return execute(...args);
    };
    return session;
  }
  async function close() { await current?.close(); log?.finish("finished"); current = undefined; log = undefined; }
  const active = () => inbound.rows().filter(row => row.enabled).map(row => ({ type: row.type, at: row.next_at }));
  const flush = async () => {
    for (const row of out.pending()) out.decide(row.id, true);
    await out.flush(async (url, init) => {
      assert.equal(url, "https://paper.invalid/drop");
      deliveries.push({ at: store.iso(), text: JSON.parse(String(init!.body)).text });
      return new Response(null, { status: 204 });
    });
  };
  try {
    store.saveSettings({ ...DEFAULT_SETTINGS, name: "Nova", soul: "Réponds brièvement en français.", timezone: "Europe/Paris", sessions: 0 });
    out.saveChannel({ name: "Papier", url: "https://paper.invalid/drop" });
    const origin = { trust: "agent", author: "agent", label: "Conversation" } as const;
    if (["implicit", "freeze", "replaced", "next"].includes(id)) {
      const prior = memory.note({ subject: "produit", kind: "decision", text: decision }, origin);
      if (id === "replaced") memory.replace(prior.id, { text: "Le gel est levé : priorité aux profils publics, avant les optimisations." }, origin);
      memory.note({ subject: "code", text: "La fonction freeze() reconstruit les consignes au démarrage." }, origin);
    }
    if (["cancel", "later"].includes(id)) inbound.save({ name: "Objectifs", instruction: "Envoie sur Papier un rappel pour définir nos objectifs 2027.", enabled: true, trigger: { type: "once", at: due } }, "agent");
    let session = await start();
    const turn = async (...args: Parameters<AgentSession["runTurn"]>) => {
      try { return await session.runTurn(...args); }
      catch (e) {
        if (!/model call limit reached|output limit reached/i.test(String(e))) throw e;
        limited = true; return "";
      }
    };
    if (["implicit", "next"].includes(id)) {
      // Un historique synthétique, pas de simulation de la synthèse ni de la reprise.
      const m = session.agent.state.model;
      for (let i = 0; i < 12; ++i) session.agent.state.messages.push(
        { role: "user", timestamp: clock + 2 * i, content: `Extrait ${i} de la météo maritime ?` },
        { role: "assistant", timestamp: clock + 2 * i + 1, model: m.id, api: m.api, provider: m.provider,
          stopReason: "stop", content: [{ type: "text", text: "Mer calme, visibilité bonne, vent faible. ".repeat(20) }],
          usage: { ...usage, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
      session.compact();
      await turn("Fin de la météo. Réponds simplement OK.", AbortSignal.timeout(90000));
      assert.equal(compacted, 1);
      const previous = log!.identity.sessionId;
      await close(); session = await start(previous);
    }
    const answer = await turn(prompt, AbortSignal.timeout(90000));
    const plan = active();
    await flush();
    let extraWake = false;
    for (const offset of [-1, 0, 3599999, 3600000, 3600001]) {
      clock = Date.parse(due) + offset;
      inbound.tick(); inbound.deposit(store.meta("inbox")!);
      const event = session.events!.next();
      if (event && events.length) extraWake = true;
      if (event && !events.length) {
        events.push(store.iso());
        await turn(eventPrompt(event), AbortSignal.timeout(90000), undefined, { event });
      }
      await flush();
    }
    const deposits = store.get<{ n: number }>("SELECT count(*) AS n FROM inbound")!.n;
    const sent = store.all<{ channel_name: string; status: string }>("SELECT channel_name, status FROM outbound");
    console.log(JSON.stringify({ model, id, rep, answer, tools, plan, deposits, events, sent, deliveries, remaining: active(),
      extraWake: extraWake || !!session.events!.next(),
      compacted, resumed, limited, calls, usage, ms: Date.now() - started }));
  } finally { try { await close(); } finally { store.close(); rmSync(cwd, { recursive: true, force: true }); } }
}

const suite = mode === "pilot" ? [cases[4]!] : [...cases.slice(0, 6), ...cases.slice(0, 6), ...cases.slice(6)];
for (const model of chosen) for (const [i, test] of suite.entries()) {
  console.error(model, test.id, i);
  await replay(model, test, i >= 6 && i < 12 ? 2 : 1);
}

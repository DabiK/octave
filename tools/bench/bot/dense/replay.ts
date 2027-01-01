import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { interactiveCompaction } from "../../../../src/cli-options.ts";
import { BotRuntime } from "../../../../src/bot/runtime.ts";
import { BotStore, DEFAULT_SETTINGS } from "../../../../src/bot/store.ts";
import { createModelAuth, hasModelAuth, modelAuthDirectory } from "../../../../src/model-auth.ts";
import { createModelAccess } from "../../../../src/models.ts";
import { AgentSession } from "../../../../src/session.ts";
import { SessionLog } from "../../../../src/session-log.ts";
import { loadResume } from "../../../../src/session-resume.ts";

import { models } from "../cases.ts";
import { eventPrompt } from "../../../../src/session-events.ts";
import { turns } from "../memoire/fixture.ts";
import { cases, deposit, seed } from "./fixture.ts";

const [flag, model, part] = process.argv.slice(2);
if (!(flag === "--live" && models.includes(model!) && ["pilot", "rest"].includes(part!)))
  throw Error("Use --live openai/<model> pilot|rest (ChatGPT subscription)");
async function oauth() {
  assert(hasModelAuth(modelAuthDirectory()), "Octave OAuth required");
  const access = createModelAccess({}, { ...await createModelAuth(undefined, undefined, { oauthOnly: true }), retry: { maxRetries: 0 } });
  await access.initialize(AbortSignal.timeout(10000));
  access.resolve(model!, { requireAuth: true });
  return access;
}
const access = await oauth();
const startedAt = Date.parse("2027-01-01T10:00Z"), now = () => startedAt;

async function replay(id: string, prompt: string, index: number, mobile: boolean) {
  const started = Date.now(), cwd = mkdtempSync("/tmp/recall-"), directory = join(cwd, "bot"), root = join(cwd, "sessions");
  const store = new BotStore(directory, { create: true, now });
  let compacted = 0, resumed = false, calls = 0, limited = false, toSummary = false, hidden = 0;
  const tools: string[] = [];
  const { rule } = seed(store);
  const selected = (note: string) => store.all<{ seq: number; id: string }>("SELECT seq, id FROM facts ORDER BY seq").filter(row => note.includes(row.id)).map(row => row.seq);
  let entry: { selected: number[]; summary: string; elsewhere: boolean } | undefined, toolResult = false;
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  const stream: StreamFn = async (m, context, options) => {
    assert(++calls <= 10 && `${m.provider}/${m.id}` === model);
    const encoded = JSON.stringify(context.messages).replaceAll(process.cwd(), "/tmp/octave").replaceAll(`/private${cwd}`, "/tmp/replay").replaceAll(cwd, "/tmp/replay")
      .replace(/\\"current_date\\":\\"[0-9-]+\\"/g, '\\"current_date\\":\\"2027-01-01\\"');
    if (encoded.includes("/Users/")) { console.error("Local path filtered: stopping"); throw Error("Unexpected local path"); }
    if (options?.sessionId?.endsWith(":compaction")) toSummary = encoded.includes(rule.text);
    if (resumed && !entry) {
      const users = context.messages.filter(m => m.role === "user").map(m => typeof m.content === "string" ? m.content :
        m.content.map(b => b.type === "text" ? b.text : "").join(""));
      const handoff = users.find(t => t.includes("[Current handoff summary")), note = users.at(-1)!;
      assert(handoff && note.includes(prompt) && note.includes("The person wrote this message themselves, in Telegram.") === mobile, "Missing handoff or question");
      assert(!users.some(t => t === rule.text), "Old turn still visible");
      const summary = handoff.slice(handoff.indexOf("\n") + 1);
      assert(summary.length < 5000 && !summary.includes("/Users/"));
      const rest = context.messages.filter(m => m.role !== "user" || !JSON.stringify(m.content).includes("[Current handoff summary"));
      entry = { selected: selected(note), summary, elsewhere: !note.includes(rule.id) && JSON.stringify(rest).includes(rule.text) };
    }
    if (resumed && context.messages.some(m => m.role === "toolResult" && JSON.stringify(m.content).includes(rule.text))) toolResult = true;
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
    log = new SessionLog({ root, cwd, model: model!, mode: "chat", environment: {}, subagents: "disabled", resumedFrom: previous });
    const session = current = await AgentSession.start({ ...access, stream }, model!, undefined, {
      cwd, now, resourceDiscovery: "none", discovery: false, subagents: "disabled", advisor: "off", effort: "low",
      maxModelCalls: 5, modelRetry: { enabled: false, maxRetries: 0, baseDelayMs: 1 },
      compaction: interactiveCompaction(true, log.directory, "on", {}),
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
      const check = spawnSync(resolve(".venv/bin/python"), ["-I", "-B", fileURLToPath(new URL("../gate.py", import.meta.url))],
        { input: args[1].code, encoding: "utf8", env: {}, timeout: 2000 });
      if (check.status !== 0 || !check.stdout.split("\n").every(name => !name || ["memory.read", "memory.search", "memory.subjects"].includes(name))) { tools.push("blocked"); throw Error("Replay allows simple bot calls only."); }
      tools.push(...check.stdout.split("\n").filter(Boolean));
      return execute(...args);
    };
    return session;
  }
  async function close() { await current?.close(); log?.finish("finished"); current = undefined; log = undefined; }
  try {
    store.saveSettings({ ...DEFAULT_SETTINGS, name: "Nova", soul: "Réponds brièvement en français.", timezone: "Europe/Paris", sessions: 0 });
    assert(rule.essential === "no" && rule.trust === "agent" && rule.status === "active");
    let session = await start();
    const m = session.agent.state.model;
    for (const [i, [, user, reply]] of turns.entries()) {
      const timestamp = startedAt - (turns.length - i) * 3600000;
      session.agent.state.messages.push({ role: "user", timestamp, content: user },
        { role: "assistant", timestamp: timestamp + 1000, model: m.id, api: m.api, provider: m.provider,
          stopReason: "stop", content: [{ type: "text", text: reply }],
          usage: { ...usage, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    }
    session.compact();
    await session.runTurn("Merci pour le point. Réponds simplement OK.", AbortSignal.timeout(90000));
    const projection = session.compaction!.projection(session.agent.state.messages);
    hidden = projection.hidden;
    assert(toSummary && compacted === 1 && hidden > 0 && !projection.messages.some(m => m.role === "user" && m.content === rule.text), "Old turn not compacted");
    const previous = log!.identity.sessionId;
    await close(); session = await start(previous);
    if (mobile) deposit(store, prompt);
    const event = session.events!.next();
    assert.equal(!!event, mobile);
    const beforeCalls = calls;
    let answer = "";
    try {
      answer = await session.runTurn(event ? eventPrompt(event) : prompt, AbortSignal.timeout(90000), undefined, event ? { event } : undefined);
    }
    catch (e) {
      if (!/model call limit reached|output limit reached/i.test(String(e))) throw e;
      limited = true;
    }
    assert(entry && resumed && !answer.includes("/Users/"));
    const replies = store.all<{ status: string; address: string }>("SELECT status, address FROM outbound");
    assert.equal(replies.length, Number(mobile));
    assert(replies.every(r => r.status === "waiting" && JSON.parse(r.address).conversation === "42"));
    console.log(JSON.stringify({ model, id, index, mobile, queued: replies.length, beforeCalls, toSummary, hidden, compacted, resumed, entry, toolResult,
      answer, tools, limited, calls, usage, ms: Date.now() - started }));
  } finally { try { await close(); } finally { store.close(); rmSync(cwd, { recursive: true, force: true }); } }
}

for (const [i, [id, prompt, mobile]] of cases.entries()) {
  if ((part === "pilot") !== (i === 0)) continue;
  console.error(model, i, id);
  await replay(id, prompt, i, mobile);
}

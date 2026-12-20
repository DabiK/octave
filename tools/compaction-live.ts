/** Vérification payante volontaire. Le second scénario injecte un seul refus local
 * avant l'envoi au fournisseur. Les décisions et synthèses restent réelles. */
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";
import type { ModelAccess } from "../src/models.ts";
import { createModelAuth } from "../src/model-auth.ts";
import { SessionLog } from "../src/session-log.ts";
import { loadResume } from "../src/session-resume.ts";
import type { ResumeBase } from "../src/session-resume.ts";
import { interactiveCompaction } from "../src/cli-options.ts";

const [, , live, selector, scenario] = process.argv;
if (live !== "--live" || !selector?.startsWith("openai/") || !["seuil", "refus"].includes(scenario ?? "")) {
  throw new Error("Usage : node tools/compaction-live.ts --live openai/MODÈLE seuil|refus");
}
const secrets = new Set<string>();
const auth = await createModelAuth(undefined, values => values.forEach(v => secrets.add(v)), { oauthOnly: true });
const provider = createModelAccess({}, auth);
const signal = AbortSignal.timeout(180_000);
await provider.initialize(signal);
const model = provider.resolve(selector);
const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-pi-live-")));
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "octave-calcul-")));
const usage: { type: string; input: number; output: number; cacheRead: number; cacheWrite: number }[] = [];
function collect(type: string, value: unknown) {
  if (!value) return;
  const { input, output, cacheRead, cacheWrite } = value as Usage;
  usage.push({ type, input, output, cacheRead, cacheWrite });
}
const publications: unknown[] = [], refusals: unknown[] = [];
let injected = false, calls = 0, namesSeen = 0, resumed = false, resumedRepl = 0, native = 0;
const access: ModelAccess = { ...provider, stream(current, context, options) {
  assert.equal(current.id, model.id);
  if (++calls > 14) throw new Error("Plafond atteint.");
  const summary = options?.sessionId?.endsWith(":compaction");
  if (summary) {
    if (JSON.stringify(context).includes("<conversation>")) native++;
  } else {
    if (context.messages.some(m => m.role === "user" && typeof m.content === "string" &&
      m.content.startsWith("[python-state snapshot") && m.content.includes("lot_persistant"))) namesSeen++;
    if (scenario === "refus" && !injected && context.messages.at(-1)?.role === "toolResult") {
      injected = true;
      const events = createAssistantMessageEventStream();
      const error: AssistantMessage = { role: "assistant", api: current.api, provider: current.provider, model: current.id,
        content: [], timestamp: Date.now(), stopReason: "error", errorMessage: "400 This model's maximum context length is 12000 tokens. However, your messages resulted in 15000 tokens",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      events.push({ type: "error", reason: "error", error });
      events.end();
      return events;
    }
  }
  return provider.stream(current, context, options);
} };

// Selon le modèle, Octave reçoit un nombre brut ou un rapport de fin structuré.
function numericAnswer(text: string): string | undefined {
  const raw = text.trim();
  if (/^\d+$/.test(raw)) return raw;
  try {
    const report = JSON.parse(raw);
    if (report?.status === "done" && !report.remaining?.length) return String(report.artifact?.answer);
  } catch { /* Une réponse libre ne valide pas le calcul. */ }
}

async function start(resume?: ResumeBase) {
  const log = new SessionLog({ root, cwd, mode: "chat", model: selector!, subagents: "disabled", secrets,
    resumedFrom: resume?.transcript.sessionId });
  const session = await AgentSession.start(access, selector!, signal, { cwd, resume, secrets, effort: "low", maxModelCalls: 7,
    subagents: "disabled", resourceDiscovery: "none", discovery: false, replDisplayChars: 32768,
    compaction: { ...interactiveCompaction(true, log.directory, "on", {}, scenario === "seuil" ? 10000 : undefined)!,
      keepRecentTokens: 250 },
    resumeSave: { directory: log.directory, sessionId: log.identity.sessionId },
    onAgent(agent, id) { log.onAgent(agent, id); },
    onTrace(e) {
      log.onTrace(e);
      if (e.type === "message" && (e.message as AssistantMessage).role === "assistant") collect("agent", (e.message as AssistantMessage).usage);
      if (e.type === "compaction_usage") collect("synthèse", e.usage);
      if (e.type === "compaction_finished") publications.push(e.trigger);
      if (e.type === "compaction_refused") refusals.push(e.reason);
      if (resume && e.type === "repl_end" && !(e.output as { isError?: boolean })?.isError) resumedRepl++;
      if (e.type === "session_resumed") resumed = true;
    } });
  return { session, id: log.identity.sessionId, async close() { await session.close(); log.finish("finished"); } };
}
let ok = false;
try {
  const first = await start();
  let pointer;
  try {
    const prompt = "Test local sans accès réseau ni fichier. Exécute exactement cette cellule une seule fois avec preview_limit=32768, puis donne seulement la somme du lot.\n" +
      "passages = globals().get('passages', 0) + 1\nlot_persistant = [127, 39, 61]\nprint('v' * " +
      (scenario === "seuil" ? "32000" : "9000") + ")\nprint(sum(lot_persistant))";
    const answer = await first.session.runTurn(prompt, signal);
    assert.ok(numericAnswer(answer) === "227", "Somme incorrecte");
    if (scenario === "seuil" && !publications.length) {
      await first.session.runTurn("Confirme seulement la somme, sans réexécuter la cellule.", signal);
    }
    pointer = first.session.compaction!.status().current;
    assert.ok(pointer, "Compaction absente");
    assert.ok(namesSeen, "Inventaire non reçu");
    assert.equal((await first.session.runtime.execute("print(passages, sum(lot_persistant))")).stdout.trim(), "1 227");
  } finally { await first.close(); }
  const base = await loadResume(root, cwd, first.id);
  const next = await start(base);
  try {
    const prior = namesSeen;
    assert.deepEqual(next.session.compaction!.status().current, pointer);
    const archived = await next.session.compaction!.handle({ type: "compaction.read", ref: pointer });
    assert.ok(archived);
    const answer = await next.session.runTurn("Utilise la liste déjà en mémoire Python. Sans la recréer ni la modifier, calcule avec le REPL la somme des carrés. Réponds uniquement par le nombre.", signal);
    assert.ok(numericAnswer(answer) === String(127 ** 2 + 39 ** 2 + 61 ** 2), "Somme des carrés incorrecte");
    assert.ok(resumedRepl > 0, "Aucune cellule après reprise");
    assert.ok(resumed && namesSeen > prior, "Inventaire absent après reprise");
    assert.equal((await next.session.runtime.execute("print(passages, sum(lot_persistant))")).stdout.trim(), "1 227");
    assert.ok(publications.includes(scenario === "seuil" ? "net" : "overflow") && native > 0);
    ok = true;
  } finally { await next.close(); }
} finally {
  console.log(JSON.stringify({ model: model.id, scenario, ok, injected, resumed, resumedRepl, native, namesSeen, publications, refusals, usage }));
  rmSync(root, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
}

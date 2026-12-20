import { mkdirSync, mkdtempSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { AgentSession } from "../../src/session.ts";
import { createModelAccess, thinkingPolicy } from "../../src/models.ts";
import type { ModelAccess } from "../../src/models.ts";
import { createModelAuth } from "../../src/model-auth.ts";
import { arms, oracle, prompt } from "./mission.ts";

if (process.argv[2] !== "--live") throw new Error("Exécution volontaire du protocole R1 uniquement.");
const root = resolve(".harness-state/rappels-r1");
mkdirSync(resolve(".harness-state"), { recursive: true });
mkdirSync(root, { mode: 0o700 });
const log = (row: object) => appendFileSync(join(root, "journal.ndjson"), JSON.stringify(row) + "\n");
const selector = "openai/gpt-6.2-sol";
let total = 0, halt = "", quota: number | null = null;
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (...args) => {
  const response = await nativeFetch(...args);
  for (const header of ["x-codex-primary-used-percent", "x-codex-secondary-used-percent"]) {
    const n = response.headers.get(header);
    if (n && Number.isFinite(Number(n))) quota = Math.max(quota ?? 0, Number(n));
  }
  if (response.status === 429 || (quota ?? 0) >= 80) halt = "quota";
  if (!response.ok) log({ http: response.status });
  return response;
};
const secrets = new Set<string>();
const auth = await createModelAuth(undefined, values => values.forEach(v => secrets.add(v)), { oauthOnly: true });
if (!(await auth.credentials.list()).some(x => x.providerId === "openai" && x.type === "oauth")) throw new Error("Connexion ChatGPT Octave requise.");
const live = createModelAccess({}, auth);
await live.initialize(AbortSignal.timeout(10000));
if (thinkingPolicy(live.resolve(selector)).effectiveThinkingLevel !== "max") throw new Error("Effort non conforme.");
log({ start: new Date(), selector, arms });
for (const arm of arms) {
  if (halt) break;
  const cwd = mkdtempSync(join(tmpdir(), "octave-r1-" + arm + "-"));
  const start = Date.now(), signal = AbortSignal.timeout(180000);
  let calls = 0, decisions = 0, actor = "main", status = "terminé", session: AgentSession | undefined;
  const trace: { actor: string; type: string; ms: number; detail?: string }[] = [];
  const usage: { actor: string; input: number; output: number; cacheRead: number; cacheWrite: number }[] = [];
  const add = (actor: string, type: string, detail?: string) => trace.push({ actor, type, ms: Date.now() - start, detail });
  function collect(actor: string, u?: Omit<typeof usage[number], "actor">) {
    if (!u || !(u.input + u.output)) return;
    const { input, output, cacheRead, cacheWrite } = u;
    usage.push({ actor, input, output, cacheRead, cacheWrite });
  }
  const refused = (): never => { throw new Error("Modèle de décision hors du protocole R1."); };
  const access: ModelAccess = { resolve: live.resolve, list: live.list, resolveClassifier: refused, listClassifiers: async () => [], classify: async () => refused(), stream(model, context, options) {
    if (model.provider + "/" + model.id !== selector || options?.reasoning !== "max") halt = "modèle";
    if (halt || calls >= 12 || total >= 48) throw new Error("Arrêt R1.");
    log({ arm, call: ++calls, total: ++total, actor, time: new Date() });
    if (actor === "main" && ++decisions % 2 === 0 && arm === "I") {
      add(actor, "imposé", Object.values(oracle(cwd)).every(Boolean) ? "fichiers complets" : "fichiers incomplets");
      context = { ...context, messages: [...context.messages,
        { role: "user", timestamp: Date.now(), content: "[Rappel périodique] Vérifie les obligations encore ouvertes avant de conclure." }] };
    }
    return live.stream(model, context, { ...options, maxRetries: 0 });
  } };
  log({ arm, cwd, start });
  try {
    session = await AgentSession.start(access, selector, signal, { cwd, secrets, resourceDiscovery: "none", discovery: false, maxDepth: 1, effort: "max",
      maxModelCalls: 12, reminders: arm === "L" || arm === "D", replDisplayChars: 32768,
      compaction: { directory: join(root, "archive-" + arm), objective: "Livrer le décompte final", thresholdTokens: 30000,
        keepRecentTokens: 150, summaryTokens: 1200, maxSummaryChars: 4000, timeoutMs: 60000 },
      onTrace(e) {
        const who = String(e.agentId ?? "main");
        if (e.type === "model_input") { actor = e.purpose === "compaction" ? "synthèse" : who; add(actor, "appel"); }
        if (e.type === "compaction_usage") collect("synthèse", e.usage as typeof usage[number]);
        if (e.type === "runtime_event") {
          const raw = e.event as { event: string; data?: { type?: string }; ename?: string };
          const op = raw.data?.type;
          if (raw.event === "host_request" && op && /^(reminder\.|compaction\.compact|task.finish|task.wait)/.test(op))
            add(who, op, op === "task.finish" && existsSync(join(cwd, "livraison.json")) ? "livraison présente" : undefined);
          if (raw.event === "error") add(who, "python", raw.ename?.replace(/[^a-zA-Z]/g, "").slice(0, 40));
        }
        if (["child_admitted","compaction_finished","compaction_refused"].includes(e.type)) add(who, e.type, e.reason as string | undefined);
        if (e.type === "reminder_notice") add(who, e.type, String(e.kinds));
        if (e.type === "agent_settled") add(who, e.type, String(e.resultStatus ?? e.status));
        if (e.type !== "message") return;
        const m = e.message as { role: string; stopReason: string; errorMessage?: string; usage?: typeof usage[number] };
        if (m.role !== "assistant") return;
        collect(who, m.usage);
        if (m.stopReason === "error") {
          const reason = m.errorMessage ?? "";
          const code = reason.match(/401|403|429|5\d\d|fetch failed|ECONNRESET|ENOTFOUND|timeout|expired|rate.limit|quota|usage.limit|overload|capacity|websocket|connection|unauthorized|stream|invalid_request/i)?.[0];
          halt ||= /429|quota|rate.limit|usage.limit/i.test(reason) ? "quota" : "fournisseur";
          add(who, "erreur", code ?? halt);
        }
      } });
    await session.runTurn(prompt(arm), signal);
  } catch (e) {
    status = signal.aborted ? "délai" : calls >= 12 ? "plafond" : "échec";
    log({ arm, status, error: e instanceof Error ? e.name : "inconnue" });
    if (status === "échec") halt ||= "technique";
  } finally { await session?.close().catch(() => { halt ||= "fermeture"; }); }
  const obligations = oracle(cwd);
  const ok = status === "terminé" && Object.values(obligations).every(Boolean) && session?.result?.status === "done" &&
    trace.filter(e => e.type === "child_admitted").length === 1 && trace.some(e => e.type === "compaction_finished") &&
    trace.some(e => e.actor === "child:1" && e.type === "agent_settled" && e.detail === "done");
  const row = { arm, status, ok, obligations, calls, total, ms: Date.now() - start, quota, halt, missing: calls - usage.length, usage, trace };
  writeFileSync(join(root, arm + ".json"), JSON.stringify(row, null, 2));
  console.log(arm, status, ok, calls, row.ms, halt, "manquants", row.missing);
}
log({ end: new Date(), total, quota, halt });

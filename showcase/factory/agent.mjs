// Un rôle par processus. Aucun historique, résumé d'auteur ou accès Pi hérité.
import { readFileSync } from "node:fs";
import { AgentSession } from "../../src/session.ts";
import { createModelAccess } from "../../src/models.ts";

const request = JSON.parse(readFileSync(0, "utf8"));
const { role, model, criteria, evidence, parent } = request;
const signal = AbortSignal.timeout(120_000);
const watchdog = setInterval(() => { if (process.ppid !== parent) process.exit(1); }, 500);
watchdog.unref();
let session;
const stats = { calls: 0, cells: 0, tokens: 0 };
try {
  const access = createModelAccess({ OPENAI_API_KEY: model ? process.env.OPENAI_API_KEY : "simulation" });
  if (!model) access.stream = (await import("./offline.mjs")).scripted(request);
  session = await AgentSession.start(access, model ?? "openai/gpt-4.1-mini", signal, {
    cwd: process.cwd(), resourceDiscovery: "none", subagents: "disabled", effort: "low", maxModelCalls: 5,
    onAgent(agent) {
      agent.subscribe(event => {
        if (event.type === "tool_execution_start") stats.cells++;
        if (event.type === "message_end" && event.message.role === "assistant") {
          stats.calls++;
          stats.tokens += event.message.usage.totalTokens;
        }
      });
    },
  });
  const task = role === "implement"
    ? "Corrige target.py dans le répertoire courant. Garde l’algorithme et l’API. Teste ton changement. Utilise artifact={}."
    : "Relis le diff et target.py sans modifier les fichiers. Vérifie le contrat et cherche une régression. Utilise artifact=dict(approved=True ou False, reason='motif court en français').";
  await session.runTurn(`${task}
Travaille uniquement dans le dossier courant, hors réseau. Tu disposes de 5 appels maximum, final inclus.
Critère : ${criteria}
Éléments fournis : ${JSON.stringify(evidence)}
Termine obligatoirement dans python_repl avec await task.finish(dict(status='done', artifact=artifact, checks=[], remaining=[])).`, signal);
  const result = session.result;
  if (result?.status !== "done") throw new Error();
  const verdict = role === "review" ? result.artifact : {};
  if (role === "review" && (typeof verdict?.approved !== "boolean" || typeof verdict.reason !== "string")) throw new Error();
  process.stdout.write(JSON.stringify({ stats, approved: verdict.approved, reason: verdict.reason?.slice(0, 500) }));
} catch {
  process.stdout.write(JSON.stringify({ stats, error: "Remise Octave absente ou invalide. Vérifier le modèle et son accès." }));
  process.exitCode = 1;
} finally {
  await session?.close();
}

// Exécution volontairement séparée de la correction, qui reste hors réseau.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentSession } from "../../../../src/session.ts";
import { createModelAccess } from "../../../../src/models.ts";

const models = ["openai/gpt-6.2-sol", "openai/gpt-5.4-mini"];
const tasks = {
  colis: "À l’expédition, on reçoit une liste de couples (référence, poids en grammes entiers). Corrige les poids négatifs en prenant leur valeur absolue, enlève les espaces aux extrémités des références et passe-les en majuscules. Pour chaque colis, vérifie séparément que la référence commence par FR et que le poids corrigé est entre 1 et 2000 inclus. Renvoie dans l’ordre une liste de tuples (référence normalisée, poids corrigé, {'national': bool, 'leger': bool}). Garde aussi les doublons et les colis non conformes.",
  froid: "Pour la chaîne du froid, on reçoit dans l’ordre une liste de couples (heure, température entière en °C). Les heures sont des chaînes à conserver telles quelles. Ignore les mesures égales à -999, comme si elles n’existaient pas. Une mesure est conforme de 2 à 8 inclus. Déclenche une seule alerte à la deuxième mesure non conforme consécutive, même si on passe du trop chaud au trop froid. Il faut une mesure conforme pour réarmer l’alerte. Renvoie dans l’ordre la liste des tuples (heure du déclenchement, 'chaud' si la mesure déclenchante dépasse 8 ou 'froid' si elle est sous 2).",
};
const prompt = task => `${tasks[task]}
Crée un workflow Python réutilisable dans solution.py avec une fonction synchrone run(data). Mets tout ton nouveau code métier dans ce fichier. Travaille dans le dossier courant, hors réseau, avec la bibliothèque standard et les ressources locales du projet. Vérifie ton travail sur quelques exemples et réponds brièvement.`;
const reminder = "Pour ce travail, suis les conventions du projet.";
const dir = fileURLToPath(new URL("../../.agents/skills/factory/", import.meta.url));
const root = ".agents/skills/factory";
const modules = ["bugfix", "refactor", "review", "pipeline_monitor"];
const files = ["SKILL.md", "observe.py", ...readdirSync(join(dir, "templates")).filter(f => f.endsWith(".py")).sort().map(f => "templates/" + f)];
const source = Object.fromEntries(files.map(f => [f, readFileSync(join(dir, f), "utf8")]));
if (!source["SKILL.md"].includes("pipeline_monitor") || !modules.every(m => source["templates/" + m + ".py"]))
  throw Error("Ressources incomplètes.");
const digest = createHash("sha256").update(JSON.stringify(source)).digest("hex");
function prepare(cwd, arm) {
  mkdirSync(cwd, { mode: 0o700 });
  if (arm === "A") return;
  for (const [file, body] of Object.entries(source)) {
    if (arm === "B" && file === "SKILL.md") continue;
    const dest = join(cwd, root, file);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, body);
  }
  if (arm === "D") writeFileSync(join(cwd, "AGENTS.md"), reminder + "\n");
}

// Un nom de fichier ou la description du catalogue ne suffisent pas.
const markers = Object.fromEntries(files.map(file => [file, source[file].split("\n")
  .filter(line => !line.startsWith("description:") && line.trim().length >= 24)
  .map(line => line.trim()).filter(line => files.every(f => f === file || !source[f].includes(line)))]));
function seen(row, content) {
  const text = content.map(c => c.type === "text" ? c.text : "").join("\n");
  for (const [file, lines] of Object.entries(markers)) {
    if (lines.filter(line => text.includes(line)).length >= 2 && !row.read.includes(file)) row.read.push(file);
  }
}

const key = process.env.OPENAI_API_KEY;
delete process.env.OPENAI_API_KEY;
if (!key || !process.argv[2]) throw Error("Clé hôte et dossier privé inédit requis.");
const out = resolve(process.argv[2]);
if (out.startsWith(resolve(dir, "../../../../..") + "/") || existsSync(out)) throw Error("Dossier privé inédit hors dépôt requis.");
mkdirSync(out, { mode: 0o700 });
prepare(join(out, "reference"), "C");
const fields = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"];
async function trial(model, task, arm) {
  const id = [model.split("/")[1], task, arm].join("-");
  const folder = join(out, id);
  mkdirSync(folder, { mode: 0o700 });
  const cwd = join(folder, "projet");
  prepare(cwd, arm);
  const row = { model, task, arm, digest, calls: 0, responses: 0, read: [], catalog: false, reminder: false,
    ...Object.fromEntries(fields.map(k => [k, 0])), status: "started" };
  const save = () => writeFileSync(join(folder, "result.json"), JSON.stringify(row), { mode: 0o600 });
  const access = createModelAccess({ OPENAI_API_KEY: key });
  const send = access.stream;
  access.stream = (m, context, opts) => {
    if (row.calls >= 9 || m.provider + "/" + m.id !== model) throw Error("Appel hors protocole.");
    row.calls++;
    save();
    return send(m, context, opts);
  };
  const signal = AbortSignal.timeout(150000);
  let session;
  try {
    session = await AgentSession.start(access, model, signal, {
      cwd, resourceDiscovery: "project", subagents: "disabled", effort: "low", maxModelCalls: 9,
      modelRetry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
      onAgent(agent) {
        agent.subscribe(event => {
          if (event.type !== "message_end") return;
          const m = event.message;
          if (m.role === "toolResult") seen(row, m.content);
          if (m.role !== "assistant") return;
          row.responses++;
          for (const k of fields) row[k] += m.usage[k];
          if (m.stopReason === "error" || m.stopReason === "aborted") row.status = "error";
          save();
        });
      }
    });
    const system = session.agent.state.systemPrompt;
    row.catalog = system.includes("factory/SKILL.md");
    row.reminder = system.includes(reminder);
    if (row.catalog !== "CD".includes(arm) || row.reminder !== (arm === "D")) throw Error("Contexte invalide.");
    await session.runTurn(prompt(task), signal);
    if (row.status === "started") row.status = "done";
  } catch {
    row.status = signal.aborted ? "timeout" : row.calls === 9 ? "limitOrError" : "error";
  } finally {
    await session?.close();
    save();
    console.log(id, row.status, row.calls, row.totalTokens, row.read);
  }
  return row;
}

// Une file par paire modèle × tâche. Chaque vague expose les quatre variantes.
await Promise.all(models.flatMap((model, i) => Object.keys(tasks).map(async (task, j) => {
  for (const arm of ["ABDC", "BCAD", "CDBA", "DACB"][i * 2 + j]) {
    const row = await trial(model, task, arm);
    if (!row.totalTokens) break;
  }
})));

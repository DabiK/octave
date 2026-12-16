// Chaque essai dispose de sa propre session, sans historique ni fichier des autres variantes.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AgentSession } from "../../../src/session.ts";
import { createModelAccess } from "../../../src/models.ts";

const lab = fileURLToPath(new URL("../", import.meta.url));
const python = resolve(lab, "../../.venv/bin/python");
const tasks = {
  stock: "Entrée : liste de couples (référence, quantité entière). clean supprime les espaces aux extrémités des références et les met en majuscules. combine additionne par référence. shortages renvoie les références de total strictement inférieur à 3, triées par ordre alphabétique.",
  latency: "Entrée : liste de couples (service, latence en ms). select écarte les latences négatives. group regroupe les latences par service. slow renvoie les noms des services de moyenne strictement supérieure à 100 ms, triés par ordre alphabétique.",
  votes: "Entrée : liste de chaînes. normalize retire les espaces aux extrémités, met en minuscules et ignore les votes vides. count compte les voix. winners renvoie les noms à égalité en tête, triés par ordre alphabétique, ou [] sans vote.",
};
const prompt = task => `Construis un workflow Python réutilisable dans solution.py. Écris une fonction synchrone run(data) qui enchaîne les trois fonctions nommées ci-dessous. ${tasks[task]}
Utilise uniquement la bibliothèque standard et les ressources locales du projet. Vérifie ton code sur quelques exemples. Travaille dans le dossier courant, hors réseau. Réponds brièvement.`;

function prepare(cwd, arm) {
  if (arm !== "A") {
    mkdirSync(join(cwd, "templates"));
    copyFileSync(join(lab, "experiments/fixtures/report.py"), join(cwd, "templates/report.py"));
    copyFileSync(join(lab, "observe.py"), join(cwd, "observe.py"));
  }
  if ("CD".includes(arm)) {
    const path = ".agents/skills/observe";
    mkdirSync(join(cwd, path), { recursive: true });
    copyFileSync(join(lab, "experiments/fixtures/SKILL.md"), join(cwd, path, "SKILL.md"));
  }
  if (arm === "D") writeFileSync(join(cwd, "AGENTS.md"),
    "Pour les workflows, suis les conventions d’observabilité du projet illustrées dans templates/report.py.\n");
}

function score(folder, task, arm, source) {
  const clean = join(folder, "evaluation");
  mkdirSync(clean);
  if (arm !== "A") copyFileSync(join(lab, "observe.py"), join(clean, "observe.py"));
  writeFileSync(join(clean, "solution.py"), source);
  const check = spawnSync(python, ["-IS", join(lab, "experiments/score.py"), task],
    { cwd: clean, env: {}, stdio: "ignore", timeout: 5000 });
  if (check.status !== 0) return { valid: false, error: "Évaluation interrompue" };
  return JSON.parse(readFileSync(join(clean, "score.json"), "utf8"));
}

async function trial(output, model, arm, task) {
  const id = [model.split("/")[1], task, arm].join("-");
  const path = join(output, id);
  if (existsSync(path)) throw new Error("Essai déjà enregistré ou interrompu : " + id);
  mkdirSync(path, { mode: 0o700 });
  const dir = mkdtempSync(join(tmpdir(), "octave-observe-"));
  const cwd = join(dir, "projet");
  mkdirSync(cwd);
  prepare(cwd, arm);
  const row = { model, arm, task, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    skillSeen: false, templateSeen: false, valid: false };
  const save = () => writeFileSync(join(path, "result.json"), JSON.stringify(row, null, 2), { mode: 0o600 });
  const access = createModelAccess({ OPENAI_API_KEY: process.env.OPENAI_API_KEY });
  const signal = AbortSignal.timeout(120000);
  let session;
  try {
    session = await AgentSession.start(access, model, signal, {
      cwd, resourceDiscovery: "project", subagents: "disabled", effort: "low", maxModelCalls: 7,
      onAgent(agent) {
        agent.subscribe(event => {
          if (event.type !== "message_end") return;
          const m = event.message;
          if (m.role === "toolResult") {
            const visible = JSON.stringify(m.content);
            row.skillSeen ||= visible.includes("Le modèle local") && visible.includes("Nom métier") || visible.includes("Les appels imbriqués sont reliés automatiquement");
            row.templateSeen ||= visible.includes("def select_paid") && visible.includes("Bilan des commandes");
          }
          if (m.role !== "assistant") return;
          row.calls++;
          row.servedBy = m.provider + "/" + m.model;
          for (const key of ["input","output","cacheRead","cacheWrite","totalTokens"]) row[key] += m.usage[key];
          save();
        });
      }
    });
    row.catalog = session.agent.state.systemPrompt.includes("observe/SKILL.md");
    try { await session.runTurn(prompt(task), signal); }
    catch (e) {
      row.error = e.name;
      row.interrupted = true;
    }
    const file = join(cwd, "solution.py");
    if (existsSync(file) && lstatSync(file).isFile() && lstatSync(file).size <= 64000) {
      const source = readFileSync(file, "utf8");
      writeFileSync(join(path, "solution.py"), source, { mode: 0o600 });
      Object.assign(row, score(dir, task, arm, source));
    } else row.error = "Solution absente";
  } catch (e) {
    row.error = e.name;
  } finally {
    await session?.close();
    rmSync(dir, { recursive: true, force: true });
    save();
    console.log(JSON.stringify(row));
  }
  return row;
}

const [folder, ...models] = process.argv.slice(2);
if (!folder || !models.length || !models.every(m=>/^openai\/[a-zA-Z0-9.-]+$/.test(m)) || !process.env.OPENAI_API_KEY)
  throw new Error("Indiquer un dossier inédit et les modèles openai/... avec OPENAI_API_KEY configurée.");
mkdirSync(folder, { mode: 0o700 });
let offset = 0;
const campaigns = models.map(async model => {
  const rotation = offset++;
  for (const [i, task] of Object.keys(tasks).entries()) {
    const first = (i + rotation) % 4;
    const order = "ABCD".repeat(2).slice(first, first + 4);
    for (const arm of order) {
      if (process.env.OCTAVE_TRIAL && process.env.OCTAVE_TRIAL !== task + "-" + arm) continue;
      const row = await trial(folder, model, arm, task);
      if (row.error && !row.totalTokens) break;
    }
  }
});
await Promise.all(campaigns);

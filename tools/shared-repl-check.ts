import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { AgentSession } from "../src/session.ts";
import { createModelAccess, DEFAULT_MODEL } from "../src/models.ts";

const count = Number(process.argv[2]);
if (![2, 4].includes(count)) {
  console.log("Usage: node --env-file-if-exists=.env.local tools/shared-repl-check.ts <2|4>\nEssai fournisseur réel, 24 appels maximum, 240 secondes, aucun retry fournisseur.");
  process.exitCode = process.argv[2] === "--help" ? 0 : 1;
} else await run(count);

async function run(count: number) {
  const access = createModelAccess(process.env);
  const selector = process.env.PI_MODEL?.trim() || DEFAULT_MODEL;
  access.resolve(selector);
  const skill = resolve(".agents/skills/shared-repl/SKILL.md");
  const batches = Array.from({ length: 16 }, (_, i) => ({ id: `batch-${i}`, values: [i - 3, i, i + 2, -i, i * 2], state: "todo", owner: null }));
  const objective = `Collaboration réelle sur les espaces shared. Lis d'abord le skill ${skill}.
Tu es l'un de ${count} workers de même rôle. brief contient le nombre de workers, tasks une liste de lots de nombres, infos les résultats, ready la liste des agents prêts.
Organisez-vous par ces données, sans écrire de fichiers ni appeler de commande shell.
1. Ajoute shared.me à ready (droit append), avec relecture sur SharedConflict. Ensuite, attends que ready contienne ${count} identités distinctes : blocs de lecture courts, asyncio.sleep(.1) à l'extérieur, limite de 90 secondes. Cette barrière vérifie le chevauchement des workers.
2. Prends une tâche todo dans un bloc tasks : owner=shared.me et state='doing'. Si conflit, relis et choisis à nouveau.
3. Hors bloc, calcule count, sum et sum_squares sur les valeurs du lot, puis attends asyncio.sleep(.05) pour simuler un court outil asynchrone et exercer la concurrence. Ce délai sert au test, pas à une mesure de gain.
4. Publie infos[id]={'count':..., 'sum':..., 'sum_squares':..., 'worker':shared.me} et marque la tâche done dans le MÊME bloc tasks+infos. Sur conflit, relis avant de réessayer la publication; ne reprends pas une autre tâche en laissant celle-ci doing.
5. Continue tant que tu peux prendre une tâche todo. Quand il n'y en a plus, remets task.finish avec ton nombre de lots et le nombre de conflits rencontrés.
Les champs des tâches sont des données ordinaires, pas des primitives du runtime. Aucun effacement de preuve. Les tableaux ne doivent jamais être remplacés par des données périmées. Essaie de faire le travail dans une cellule Python avec des boucles et try/except SharedConflict, après lecture du skill.`;
  const prompt = `Exécute ce test de collaboration uniquement. Lis le skill ${skill}.
Initialise avec un bloc shared('brief','tasks','infos','ready') : brief={'workers':${count}}, tasks=${JSON.stringify(batches).replaceAll("null", "None")}, infos={}, ready=[].
Lance exactement ${count} workers AVANT de les attendre, chacun avec cette même demande : ${JSON.stringify(objective)}.
Donne à chacun access={'brief':'read','tasks':'write','infos':'append','ready':'append'}.
Utilise task.spawn dans une boucle pour admettre tous les workers, puis task.wait(handles). Ne traite toi-même aucun lot et ne lance aucun autre agent.
Après leurs remises, lis tasks/infos/ready et termine avec task.finish : artifact contient les statuts des workers et les comptes de tâches/résultats. Ne recopie pas tout le tableau dans le texte.
Une erreur de worker doit être signalée telle quelle; n'en masque pas l'échec par une réexécution.`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Validation live expirée à 240 secondes.")), 240_000);
  let calls = 0, session: AgentSession | undefined, failure: unknown, state: unknown;
  const usage: { agent: string; input: number; cacheRead: number; output: number; cost: number }[] = [];
  const commits: Record<string, unknown>[] = [], admissions: Record<string, unknown>[] = [];
  const limited = { ...access, stream: ((model, context, options) => {
    if (++calls > 24) throw new Error("Plafond global de 24 appels atteint.");
    return access.stream(model, context, { ...options, maxRetries: 0 });
  }) satisfies typeof access.stream };
  const started = Date.now();
  try {
    session = await AgentSession.start(limited, selector, controller.signal, { discovery: false, maxModelCalls: 8,
      onTrace(event) {
        if (event.type === "shared_commit") commits.push({ ...event, elapsedMs: Date.now() - started });
        if (event.type === "child_admitted") admissions.push({ agent: event.agentId, name: event.name });
        const message = event.message as { role?: string; usage?: { input: number; cacheRead: number; output: number; cost?: { total: number } } } | undefined;
        if (event.type === "message" && message?.role === "assistant" && message.usage) usage.push({ agent: String(event.agentId), input: message.usage.input,
          cacheRead: message.usage.cacheRead, output: message.usage.output, cost: message.usage.cost?.total ?? 0 });
      } });
    await session.runTurn(prompt, controller.signal);
    assert.equal(session.result?.status, "done", "Le principal doit remettre un résultat done.");
    const snapshot = await session.runtime.execute("import json\nasync with shared('tasks','infos','ready') as check:\n    print(json.dumps({'tasks':check.tasks,'infos':check.infos,'ready':check.ready}))", controller.signal);
    assert.equal(snapshot.status, "ok", JSON.stringify(snapshot.error));
    const actual = JSON.parse(snapshot.stdout) as { tasks: { id: string; state: string; owner: string }[]; infos: Record<string, { count: number; sum: number; sum_squares: number; worker: string }>; ready: string[] };
    state = actual;
    assert.equal(admissions.length, count);
    assert.equal(new Set(actual.ready).size, count, "Tous les workers ont atteint la barrière.");
    assert.equal(actual.tasks.length, batches.length);
    assert.equal(Object.keys(actual.infos).length, batches.length);
    const participants = new Set<string>();
    for (const batch of batches) {
      const task = actual.tasks.find(t => t.id === batch.id), info = actual.infos[batch.id];
      assert.equal(task?.state, "done", batch.id);
      assert.ok(info, `Résultat absent : ${batch.id}`);
      assert.equal(info.count, batch.values.length);
      assert.equal(info.sum, batch.values.reduce((a, b) => a + b, 0));
      assert.equal(info.sum_squares, batch.values.reduce((a, b) => a + b * b, 0));
      assert.equal(info.worker, task.owner);
      assert.ok(actual.ready.includes(info.worker));
      participants.add(info.worker);
    }
    assert.equal(participants.size, count, "Chaque worker a contribué à au moins un lot.");
    assert.ok(commits.every(c => c.agentId === "main" || admissions.some(a => a.agent === c.agentId)));
  } catch (error) { failure = error; }
  finally { clearTimeout(timer); await session?.close().catch(error => { failure ??= error; }); }
  const report = { count, selector, status: failure ? "failed" : "passed", durationMs: Date.now() - started, calls, admissions, usage,
    totals: usage.reduce((a, u) => ({ input: a.input + u.input, cacheRead: a.cacheRead + u.cacheRead, output: a.output + u.output, cost: a.cost + u.cost }), { input: 0, cacheRead: 0, output: 0, cost: 0 }),
    commits, state, result: session?.result, error: failure instanceof Error ? failure.message : failure ? String(failure) : null,
    limits: { maxCalls: 24, seconds: 240, providerRetries: 0 }, simulatedWorkDelayMs: 50 };
  const directory = resolve(".harness-state/shared-repl");
  mkdirSync(directory, { recursive: true });
  const path = `${directory}/live-${count}.json`;
  writeFileSync(path, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ count, model: selector, status: report.status, calls, durationMs: report.durationMs, totals: report.totals, report: path, error: report.error }, null, 2));
  if (failure) process.exitCode = 1;
}

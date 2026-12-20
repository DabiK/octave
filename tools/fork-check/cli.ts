import { AgentSession } from "../../src/session.ts";
import { createModelAccess, DEFAULT_MODEL } from "../../src/models.ts";

const MAX_CALLS = 16, SECONDS = 240;
const usage = `Usage: node --env-file-if-exists=.env.local tools/fork-check/cli.ts live <inherit|fresh|spawn>
Validation fournisseur réelle : ${SECONDS} s / ${MAX_CALLS} appels au total, sans retry. Aucun appel avec --help.
inherit : branches sur la session fournisseur du parent ; fresh : session neuve par branche ; spawn : témoin, workers vierges.
Affiche par agent et par appel : entrée fraîche, cache lu, sortie.`;

const args = process.argv.slice(2);
const mode = args[1];
if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) console.log(usage);
else if (args.length === 2 && args[0] === "live" && (mode === "inherit" || mode === "fresh" || mode === "spawn")) await live(mode);
else { console.error(usage); process.exitCode = 1; }

async function live(mode: "inherit" | "fresh" | "spawn") {
  const access = createModelAccess(process.env);
  const selector = process.env.PI_MODEL?.trim() || DEFAULT_MODEL;
  access.resolve(selector);
  // The model rarely delegates unprompted: the scenario dictates the cells so every mode runs the same shape.
  const delegate = mode === "spawn"
    ? "handles = [await task.spawn(t, name=n) for n, t in tasks.items()]"
    : "handles = [await task.fork(t, name=n) for n, t in tasks.items()]";
  const prompt = `Suis exactement ce protocole de validation, sans autre travail.
Cellule 1 : lis README.md, src/session.ts et src/repl-tool.ts dans un dict files (chemin -> texte) et affiche seulement leurs tailles.
Cellule 2 :
tasks = {'limites': "À partir du contexte déjà établi, liste en 3 points les limites LIMITS de src/session.ts, puis remets-les avec task.finish.", 'outil': "À partir du contexte déjà établi, donne en 3 points ce que fait pythonReplTool dans src/repl-tool.ts, puis remets-les avec task.finish."}
${delegate}
rows = await task.wait(handles)
print([(r.name, r.status) for r in rows])
Cellule 3 : remets avec task.finish un artifact {'limites': ..., 'outil': ...} repris des remises reçues.`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SECONDS * 1000);
  const rows: { agent: string; call: number; input: number; cacheRead: number; output: number }[] = [];
  const counts = new Map<string, number>();
  let calls = 0, session: AgentSession | undefined, failure: unknown;
  const limited = { ...access, stream: ((model, context, options) => {
    if (calls >= MAX_CALLS) throw new Error("Plafond global de validation atteint.");
    calls++;
    return access.stream(model, context, { ...options, maxRetries: 0 });
  }) satisfies typeof access.stream };
  const started = Date.now();
  try {
    session = await AgentSession.start(limited, selector, controller.signal, { resourceDiscovery: "none", discovery: false, maxModelCalls: MAX_CALLS,
      ...(mode === "spawn" ? {} : { forkSession: mode }),
      onTrace(event) {
        const message = event.message as { role?: string; usage?: { input: number; cacheRead: number; output: number } } | undefined;
        if (event.type !== "message" || message?.role !== "assistant" || !message.usage) return;
        const agent = String(event.agentId), call = (counts.get(agent) ?? 0) + 1;
        counts.set(agent, call);
        rows.push({ agent, call, input: message.usage.input, cacheRead: message.usage.cacheRead, output: message.usage.output });
      } });
    await session.run(prompt, controller.signal);
  } catch (error) { failure = error; }
  finally { clearTimeout(timer); await session?.close().catch(() => {}); }
  console.log(`mode=${mode} model=${selector} appels=${calls} durée=${((Date.now() - started) / 1000).toFixed(1)}s statut=${failure ? "échec" : session?.result?.status ?? "sans remise"}`);
  console.log("agent\tappel\tentrée fraîche\tcache lu\tsortie");
  for (const row of rows) console.log(`${row.agent}\t${row.call}\t${row.input}\t${row.cacheRead}\t${row.output}`);
  const total = (key: "input" | "cacheRead" | "output") => rows.reduce((sum, row) => sum + row[key], 0);
  console.log(`total\t-\t${total("input")}\t${total("cacheRead")}\t${total("output")}`);
  if (failure) { console.error(failure instanceof Error ? failure.message : "Échec."); process.exitCode = 1; }
}

import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { ADAPTERS, GO_MODEL } from "./types.ts";
import type { Adapter } from "./types.ts";
import { defaultModel } from "./adapters.ts";
import { runBenchmark } from "./runner.ts";
import { freezeInputs } from "./inputs.ts";
import type { BenchOptions } from "./runner.ts";

export const usage = `Usage : npm run bench -- --prompt "Lis README.md et résume trois faits." --input README.md --runs 3
  --prompt TEXT           Texte exact commun (exclusif avec --prompt-file)
  --prompt-file PATH      Fichier UTF-8 contenant le prompt
  --input PATH            Fichier explicite relatif au cwd ; répétable, aucun secret/symlink
  --runs N                Répétitions par adaptateur (défaut 3, 1..100)
  --adapters LIST         codex,opencode,claude,local (défaut tous)
  --model ID              Modèle Go commun (défaut ${GO_MODEL})
  --adapter-model A=ID    Modèle explicite d'un adaptateur ; répétable, écarts signalés
  --bin A=PATH            Exécutable codex/opencode/claude ; répétable
  --timeout-ms N          Délai par processus (défaut 180000)
  --trace local|off       Sidecar REPL/contexte local privé et expurgé (défaut off)
  --output DIR           Nouveau dossier de campagne (défaut benchmark-results/date-uuid)
  --help                  Aide hors ligne ; ne lance aucun fournisseur

Vrais agents et appels facturables uniquement sur exécution demandée. Essais séquentiels,
sessions/cwd privés, entrées figées et hachées, JSON+Markdown+réponses expurgées.
Clés uniquement par environnement : OPENCODE_GO_API_KEY (prioritaire), OPENCODE_API_KEY ;
OPENAI_API_KEY pour un modèle local openai/... explicite. .env.local chargé par npm run bench.
Les variables déjà exportées ont priorité sur .env.local. Aucun login/config global utilisé.`;

function adapter(value: string): Adapter {
  if (!(ADAPTERS as readonly string[]).includes(value)) throw new Error(`Unknown adapter: ${value}`);
  return value as Adapter;
}
function positive(value: string, name: string, max: number): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error(`${name} must be an integer from 1 to ${max}`);
  return n;
}
export async function parseArgs(args: string[], cwd: string): Promise<BenchOptions> {
  let prompt: string | undefined, promptFile: string | undefined, commonModel = GO_MODEL;
  const options: BenchOptions = { source: cwd, prompt: "", inputs: [], adapters: [...ADAPTERS], runs: 3, timeoutMs: 180_000,
    output: resolve(cwd, "benchmark-results", `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID().slice(0, 8)}`), models: {}, commands: {} };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]!;
    const value = args[++index];
    if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
    switch (flag) {
      case "--prompt": if (prompt !== undefined) throw new Error("Duplicate prompt"); prompt = value; break;
      case "--prompt-file": if (promptFile) throw new Error("Duplicate prompt-file"); promptFile = resolve(cwd, value); break;
      case "--input": options.inputs.push(value); break;
      case "--runs": options.runs = positive(value, flag, 100); break;
      case "--timeout-ms": options.timeoutMs = positive(value, flag, 3_600_000); break;
      case "--trace":
        if (!["local", "off"].includes(value)) throw new Error("--trace expects local or off");
        options.trace = value === "local" ? "local" : undefined; break;
      case "--adapters": options.adapters = [...new Set(value.split(",").map(adapter))]; break;
      case "--model": if (value.includes("/")) throw new Error("--model expects a Go model ID without provider prefix"); commonModel = value; break;
      case "--output": options.output = resolve(cwd, value); break;
      case "--adapter-model": case "--bin": {
        const equal = value.indexOf("=");
        if (equal < 1 || equal === value.length - 1) throw new Error(`${flag} expects adapter=value`);
        const name = adapter(value.slice(0, equal));
        if (flag === "--adapter-model") options.models[name] = value.slice(equal + 1);
        else { if (name === "local") throw new Error("Local always uses the current Node runtime"); options.commands![name] = value.slice(equal + 1); }
        break;
      }
      default: throw new Error(`Unknown flag: ${flag}`);
    }
  }
  if ((prompt === undefined) === (promptFile === undefined)) throw new Error("Provide exactly one --prompt or --prompt-file");
  options.prompt = prompt ?? (await freezeInputs(cwd, [promptFile!]))[0]!.data.toString("utf8");
  if (!options.prompt.trim()) throw new Error("Prompt must not be empty");
  if (!options.inputs.length) throw new Error("At least one explicit --input is required");
  for (const name of options.adapters) options.models[name] ??= defaultModel(name, commonModel);
  return options;
}

export async function main(args: string[]): Promise<void> {
  if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) { process.stdout.write(usage + "\n"); return; }
  const options = await parseArgs(args, process.cwd());
  const controller = new AbortController();
  let code = 0;
  const interrupt = () => { code = 130; controller.abort(); };
  const terminate = () => { code = 143; controller.abort(); };
  process.on("SIGINT", interrupt); process.on("SIGTERM", terminate);
  try {
    const data = await runBenchmark(options, process.env, controller.signal, text => process.stdout.write(text + "\n"));
    process.stdout.write(`Rapports : ${options.output}/report.md et results.json\n`);
    process.exitCode = code || (data.trials.some(trial => trial.status !== "ok") ? 1 : 0);
  } finally { process.off("SIGINT", interrupt); process.off("SIGTERM", terminate); }
}

if (import.meta.main) {
  try { await main(process.argv.slice(2)); }
  catch { process.stderr.write("Benchmark interrompu avant exécution : vérifier flags, fichiers, chemins et permissions (--help).\n"); process.exitCode = 1; }
}

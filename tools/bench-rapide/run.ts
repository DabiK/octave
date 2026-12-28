// Banc court : Codex, OpenCode et Octave sur des tâches DeepSWE. Voir docs/benchmark-protocole.md.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { fakeModel, type Shape } from "./fake-model.ts";
import { EFFORT, makePlan, MODELS, TASKS, TOOLS, verdict, type Tool, type Trial } from "./plan.ts";
import { startRelay, subscriptionSend, type CallRow } from "./relay.ts";

const { values } = parseArgs({ options: {
  live: { type: "boolean", default: false }, tasks: { type: "string" }, out: { type: "string" }, cap: { type: "string", default: "40" },
  only: { type: "string", multiple: true }, model: { type: "string", multiple: true }, tool: { type: "string", multiple: true }, blocks: { type: "string", default: "2" },
  control: { type: "boolean", default: false }, port: { type: "string", default: "18787" },
} });
if (!values.tasks || !values.out) throw new Error("Usage: run.ts --tasks DIR --out DIR [--live] [--cap POINTS] [--only TASK] [--model MODEL] [--tool TOOL] [--blocks N] [--control]");
const here = dirname(fileURLToPath(import.meta.url)), out = resolve(values.out), tasks = resolve(values.tasks), port = Number(values.port);
const cap = Number(values.cap), parallel = Number(values.blocks);
if (!(cap > 0 && cap <= 40)) throw new Error("--cap must be between 0 and 40 points, the limit set by the account owner.");
mkdirSync(join(out, "jobs"), { recursive: true });
const lines = <T>(name: string): T[] => existsSync(join(out, name)) ? readFileSync(join(out, name), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as T) : [];
const append = (name: string, row: unknown) => appendFileSync(join(out, name), JSON.stringify(row) + "\n");

const VOLUMES: Record<Tool, string> = { codex: "codex-bench-0.180.0", opencode: "opencode-bench-2.6.7", octave: "octave-bench-1239d1e" };
const AGENTS: Record<Tool, string> = { codex: "BenchCodex", opencode: "BenchOpenCode", octave: "BenchOctave" };
interface RunRow extends Trial { id: string; attempt: number; verdict: string; reward: number | null; error: string | null; startedAt: string; agentSeconds: number | null; patchBytes: number | null;
  calls: number; refused: string[]; effortMismatches: number; unmetered: number; input: number; cacheRead: number; output: number; reasoning: number; usd: number; points: number }

const previous = lines<CallRow>("calls.jsonl"), done = lines<RunRow>("runs.jsonl"), shapes: Shape[] = [];
const relay = await startRelay({ send: values.live ? await subscriptionSend() : fakeModel(shapes), port, capPoints: cap,
  spentPoints: previous.reduce((sum, row) => sum + (row.points ?? 0), 0), onRow: row => append("calls.jsonl", row) });

/** Copie de la tâche. Le noyau de Docker Desktop ne permet pas l'isolement de Harbor : ses deux consignes réseau sont retirées, et Docker
 * les applique à leur place. L'agent passe par le réseau fermé d'`overlay` ; le vérificateur n'a aucun réseau. */
function prepareTask(task: string): string {
  const target = join(out, "tasks", task);
  if (existsSync(target)) return target;
  cpSync(join(tasks, task), target, { recursive: true });
  const file = join(target, "task.toml"), text = readFileSync(file, "utf8");
  const changed = text.replaceAll('network_mode = "no-network"\n', "");
  if (text.split("no-network").length !== 3 || changed.includes("network_mode")) throw new Error(`Unexpected task.toml for ${task}`);
  writeFileSync(file, changed);
  writeFileSync(join(target, "tests", "docker-compose.yaml"), "services:\n  main:\n    network_mode: none\n");
  return target;
}

// Des plages propres au banc : celles que Docker attribue seul s'épuisent quand la machine porte déjà une trentaine de réseaux.
let subnets = (port % 8) * 32;
function overlay(tool: Tool): string {
  const base = `10.213.${subnets}`;
  subnets = Math.floor(subnets / 32) * 32 + (subnets + 1) % 32;
  const launcher = tool === "octave" ? `\n      - ${JSON.stringify(`${join(here, "octave-headless.ts")}:/opt/octave/tools/bench-rapide/octave-headless.ts:ro`)}` : "";
  return `services:
  main:
    platform: linux/amd64
    networks: !override [cage]
    depends_on: [relay]
    volumes:
      - ${VOLUMES[tool]}:/opt/${tool}:ro${launcher}
  relay:
    image: alpine/socat:1.8.0.3
    platform: linux/arm64
    command: ["TCP-LISTEN:8080,fork,reuseaddr", "TCP:host.docker.internal:${port}"]
    networks:
      cage: { aliases: [relay.bench] }
      default: {}
networks:
  default:
    ipam: { config: [{ subnet: ${base}.0/28 }] }
  cage:
    internal: true
    ipam: { config: [{ subnet: ${base}.16/28 }] }
    driver_opts:
      com.docker.network.bridge.gateway_mode_ipv4: isolated
volumes:
  ${VOLUMES[tool]}:
    external: true
`;
}

const children = new Set<ReturnType<typeof spawn>>();
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { stopping = true; for (const child of children) child.kill("SIGINT"); });

/** Mémoire libre du Mac, en pour cent. Le 28 décembre, il a redémarré faute de mémoire : un essai attend plutôt que d'aggraver la situation. */
const freeMemory = (): number => Number(execFileSync("sysctl", ["-n", "kern.memorystatus_level"], { encoding: "utf8" }));
async function waitForMemory(lane: number): Promise<void> {
  const needed = lane === 0 ? 30 : 45;
  for (let warned = false; !stopping && freeMemory() < needed;) {
    if (!warned) process.stdout.write(`${new Date().toISOString().slice(11, 19)} lane ${lane} waits: ${freeMemory()}% memory free, ${needed}% needed\n`);
    warned = true;
    await new Promise(next => setTimeout(next, 30_000));
  }
}

async function harbor(name: string, task: string, tool: Tool, agent: string[], url: string): Promise<{ job: string; result: any }> {
  const job = join(out, "jobs", name), file = join(out, "overlays", `${name}.yaml`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, overlay(tool));
  // Un dossier déjà là vient d'un essai interrompu avant son enregistrement : Harbor refuserait de le reprendre.
  rmSync(job, { recursive: true, force: true });
  // Environnement minimal : aucune clé ni connexion de la machine n'atteint Harbor.
  const env = { PATH: process.env.PATH, HOME: homedir(), LANG: "en_US.UTF-8", DOCKER_DEFAULT_PLATFORM: "linux/amd64", PYTHONPATH: here, BENCH_RELAY_URL: url, OPENAI_API_KEY: "bench-relay-placeholder", HARBOR_TELEMETRY: "off" };
  await new Promise<void>(finish => {
    const child = spawn("harbor", ["run", "-p", prepareTask(task), ...agent, "--extra-docker-compose", file,
      "-o", join(out, "jobs"), "--job-name", name, "-n", "1", "-r", "0", "-y", "-q"], { cwd: out, env, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { text = (text + chunk).slice(-20_000); });
    child.on("close", () => { children.delete(child); mkdirSync(job, { recursive: true }); writeFileSync(join(job, "harbor-output.txt"), text); finish(); });
  });
  const file2 = globSync(join(job, "*", "result.json"))[0];
  return { job, result: file2 ? JSON.parse(readFileSync(file2, "utf8")) : undefined };
}
const seconds = (span: { started_at?: string; finished_at?: string } | null | undefined) => span?.started_at && span.finished_at ? Math.round((Date.parse(span.finished_at) - Date.parse(span.started_at)) / 1000) : null;

/** Contrôle d'une tâche sans modèle, dans la même cage : la solution de référence doit passer, un correctif vide doit échouer. */
async function runControl(task: string, agent: "oracle" | "nop"): Promise<void> {
  const { result } = await harbor(`control-${task}-${agent}`, task, "codex", ["-a", agent], "http://relay.bench:8080/r/none/v1");
  const reward = result?.verifier_result?.rewards?.reward ?? null, row = { task, agent, reward, ok: reward === (agent === "oracle" ? 1 : 0), error: result?.exception_info?.exception_type ?? null, verifierSeconds: seconds(result?.verifier) };
  if (stopping) return;
  append("control.jsonl", row);
  process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${JSON.stringify(row)}\n`);
}

async function runTrial(trial: Trial, attempt: number): Promise<RunRow> {
  const id = createHash("sha256").update(`${trial.task}/${trial.model}/${trial.tool}/${attempt}`).digest("hex").slice(0, 12);
  const url = `http://relay.bench:8080${relay.open({ id, model: trial.model, effort: EFFORT })}`, startedAt = new Date().toISOString(), first = relay.rows.length;
  const name = `${trial.model.slice(8)}-${trial.task}-${trial.tool}-${attempt}`;
  const { job, result } = await harbor(name, trial.task, trial.tool, ["-a", `bench_agents:${AGENTS[trial.tool]}`, "-m", `openai/${trial.model}`], url);
  relay.close(id);
  const rows = relay.rows.slice(first).filter(row => row.run === id), sent = rows.filter(row => row.kind === "call"), sum = (pick: (row: CallRow) => number | undefined) => sent.reduce((total, row) => total + (pick(row) ?? 0), 0);
  const reward = result?.verifier_result?.rewards?.reward ?? null, patch = globSync(join(job, "*", "artifacts", "**", "model.patch"))[0];
  const refused = rows.filter(row => row.kind === "refused").map(row => row.reason!);
  const row: RunRow = { ...trial, id, attempt, startedAt, reward, error: result?.exception_info?.exception_type ?? (result ? null : "no result"),
    verdict: verdict({ calls: sent.length, refused, statuses: sent.map(item => item.status), unmetered: 0, cap: refused.includes("bench_quota_cap") }, typeof reward === "number" && reward >= 0),
    agentSeconds: seconds(result?.agent_execution), patchBytes: patch ? readFileSync(patch).length : null, calls: sent.length, refused: [...new Set(refused)],
    effortMismatches: sent.filter(item => item.effortMismatch).length, unmetered: sent.filter(item => !item.usage).length,
    input: sum(item => item.usage?.input), cacheRead: sum(item => item.usage?.cacheRead), output: sum(item => item.usage?.output), reasoning: sum(item => item.usage?.reasoning), usd: sum(item => item.usd), points: sum(item => item.points) };
  if (!stopping) append("runs.jsonl", row);
  process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${name} ${row.verdict} reward=${row.reward} error=${row.error} ${row.agentSeconds}s calls=${row.calls} usd=${row.usd.toFixed(3)} points=${relay.spentPoints().toFixed(2)}/${cap}${refused.length ? ` refused=${row.refused}` : ""}\n`);
  return row;
}

const chosen = makePlan(MODELS, TASKS).map(block => block.filter(trial => (!values.only || values.only.includes(trial.task)) && (!values.model || values.model.includes(trial.model)) && (!values.tool || values.tool.includes(trial.tool)))).filter(block => block.length);
writeFileSync(join(out, "plan.json"), JSON.stringify({ live: values.live, cap, effort: EFFORT, tools: TOOLS, blocks: chosen }, null, 2));
const queue = values.control ? [] : [...chosen];
const controls = !values.control ? [] : TASKS.filter(task => !values.only || values.only.includes(task)).flatMap(task => (["oracle", "nop"] as const).map(agent => ({ task, agent })));
await Promise.all(Array.from({ length: parallel }, async (_, lane) => {
  for (let item = controls.shift(); item && !stopping; item = controls.shift()) { await waitForMemory(lane); await runControl(item.task, item.agent); }
  for (let block = queue.shift(); block; block = queue.shift()) for (const trial of block) {
    const past = done.filter(row => row.task === trial.task && row.model === trial.model && row.tool === trial.tool);
    if (past.some(row => row.verdict === "valid" || row.verdict === "ungraded")) continue;
    let attempt = past.length + 1, stalled = past.filter(row => row.verdict === "no-call").length;
    while (!stopping && !relay.halted()) {
      await waitForMemory(lane);
      if (stopping) break;
      const row = await runTrial(trial, attempt++);
      if (row.verdict === "no-call" && ++stalled < 2) continue;
      // Un refus de débit du fournisseur se rejoue après une pause, trois fois au plus.
      if (row.verdict === "quota" && !relay.halted() && attempt <= 4) { await new Promise(next => setTimeout(next, 120_000)); continue; }
      break;
    }
  }
}));
await relay.stop();
if (shapes.length) writeFileSync(join(out, "shapes.json"), JSON.stringify(shapes, null, 2));
process.stdout.write(`Finished. ${relay.spentPoints().toFixed(2)} points estimated.${relay.halted() ? ` Halted: ${relay.halted()}.` : ""}\n`);

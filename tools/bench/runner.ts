import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { copyInputs, freezeInputs, sha256 } from "./inputs.ts";
import { defaultModel, makeSpec, privateEnvironment } from "./adapters.ts";
import { applyOpenCodeExport, parseEvents } from "./parsers.ts";
import { redactor, runProcess } from "./process.ts";
import { compactTable, markdownReport, summary } from "./report.ts";
import { emptyMetrics } from "./types.ts";
import type { Adapter, Benchmark, Trial } from "./types.ts";
import { inspectTrace, TRACE_FAILURE_MESSAGE } from "./local-trace.ts";

export interface BenchOptions {
  source: string; prompt: string; inputs: string[]; adapters: Adapter[]; runs: number; timeoutMs: number;
  output: string; models: Partial<Record<Adapter, string>>; commands?: Partial<Record<Adapter, string>>;
  trace?: "local";
}

export function schedule(adapters: Adapter[], runs: number): { adapter: Adapter; run: number }[] {
  return Array.from({ length: runs }, (_, index) => {
    const shift = index % adapters.length;
    return [...adapters.slice(shift), ...adapters.slice(0, shift)].map(adapter => ({ adapter, run: index + 1 }));
  }).flat();
}

export async function runBenchmark(options: BenchOptions, environment: NodeJS.ProcessEnv, signal?: AbortSignal,
  progress: (text: string) => void = () => {}): Promise<Benchmark> {
  if (process.platform === "win32") throw new Error("Process-group cleanup is currently supported on POSIX only");
  const clean = redactor(environment);
  const inputs = await freezeInputs(resolve(options.source), options.inputs);
  for (const [name, value] of Object.entries(environment)) {
    if (/KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL/i.test(name) && value && value.length >= 4
      && (options.prompt.includes(value) || inputs.some(input => input.data.includes(Buffer.from(value)))))
      throw new Error("Prompt or input contains a configured credential; refused before execution");
  }
  const output = resolve(options.output);
  await mkdir(resolve(output, ".."), { recursive: true });
  await mkdir(output, { mode: 0o700 }); // Refuse to overwrite a campaign.
  await copyInputs(inputs, join(output, "inputs"));
  const models = Object.fromEntries(options.adapters.map(adapter => [adapter, options.models[adapter] ?? defaultModel(adapter)]));
  const normalized = Object.values(models).map(model => model.replace(/^opencode-go\//, ""));
  const data: Benchmark = {
    schemaVersion: 1, startedAt: new Date().toISOString(), prompt: clean(options.prompt), promptSha256: sha256(options.prompt),
    inputs: inputs.map(({ data: _data, ...input }) => input), adapters: options.adapters, requestedRuns: options.runs, timeoutMs: options.timeoutMs,
    comparison: new Set(normalized).size === 1 ? "Même identifiant demandé ; modèle réellement observé à contrôler, API et harnesses différents."
      : "MODÈLES DIFFÉRENTS explicitement configurés : aucune attribution des écarts au seul harness.",
    protocol: [
      "Même prompt exact et mêmes octets d’entrée pour tous les essais ; SHA-256 figés avant le premier processus.",
      "Essais séquentiels, ordre tournant par répétition ; répertoires et sessions neufs, aucune reprise.",
      "Cwd et état CLI temporaires hors des ancêtres du projet source ; HOME/USERPROFILE/XDG/CODEX_HOME/CLAUDE_CONFIG_DIR neufs, sans auth/configuration, MCP/plugins, mémoire ou historique personnels hérités ; aucun .env n’est copié. Les dossiers work archivés contiennent les entrées initiales, pas l’état privé du CLI.",
      "Codex : exec ephemeral, ignore-user-config, ignore-rules, project_doc_max_bytes=0, read-only, Go Responses ; Claude : setting-sources vide, safe-mode, strict MCP vide, CLAUDE_CODE_DISABLE_AUTO_MEMORY=1, no-session-persistence, dontAsk, Go Anthropic ; OpenCode : standalone auto, project config et fallback Claude désactivés, Go natif ; local : vraie AgentSession et Python natif.",
      "Les credentials vont uniquement dans la mémoire/environnement du processus concerné ; les sorties persistées sont expurgées. L’isolation de cwd ne constitue pas une sandbox de sécurité commune.",
      "La durée inclut le démarrage du processus. Premier stdout n’est pas un temps au premier token. Les sessions neuves ne garantissent pas un cache serveur froid.",
      "Les prompts/outils natifs sont conservés. Claude safe-mode désactive les personnalisations, pas les outils intégrés ; ses alias auxiliaires sont alignés sur le modèle demandé. Aucun repli de modèle configuré.",
      "Local : max demandé pour le principal et chaque enfant ; maximum disponible selon le catalogue Pi. Les événements agent/call enregistrent requestedThinkingLevel, effectiveThinkingLevel, supportedThinkingLevels et thinkingLimitation ; la trace locale optionnelle observe aussi le payload pré-envoi. Ce réglage n'atteste pas son application côté serveur et ne modifie pas les trois CLI externes.",
      "Les extensions intégrées restent natives. Les politiques système/administrateur ou intégrations gérées par une organisation peuvent s’appliquer ; aucune tentative de contournement. L’isolation personnelle ne garantit pas une réduction de tokens.",
    ], trials: [],
  };
  const save = async () => {
    await writeFile(join(output, "results.json"), clean(JSON.stringify({ ...data, summary: options.adapters.map(adapter => summary(data, adapter)) }, null, 2)) + "\n", { mode: 0o600 });
    await writeFile(join(output, "report.md"), clean(markdownReport(data)), { mode: 0o600 });
  };
  await save();
  const versions = new Map<Adapter, string | null>();
  for (const [index, entry] of schedule(options.adapters, options.runs).entries()) {
    if (signal?.aborted) break;
    const { adapter, run } = entry;
    const folder = join(output, `${String(index + 1).padStart(2, "0")}-${adapter}-${run}`);
    await copyInputs(inputs, join(folder, "work"));
    const artifact = (file: string) => relative(output, join(folder, file)).split("\\").join("/");
    const trial: Trial = { adapter, run, order: index + 1, requestedModel: models[adapter]!, trialId: randomUUID(), executedWorkdir: null,
      version: null, status: "error", exitCode: null, signal: null, error: null, durationMs: 0, firstStdoutMs: null,
      firstTokenMs: null, outputTruncated: false, answerSha256: sha256(""), collection: null, metrics: emptyMetrics(),
      artifacts: { answer: artifact("answer.txt"), events: artifact("events.jsonl"), stderr: artifact("stderr.txt"), workdir: artifact("work") } };
    const state = await mkdtemp(join(tmpdir(), "harness-bench-"));
    const workdir = join(state, "case");
    trial.executedWorkdir = workdir;
    let stdout = "", stderr = "", answer = "";
    let loggerFailed = false;
    const tracePath = adapter === "local" && options.trace === "local" ? join(folder, "local-trace.jsonl") : undefined;
    if (tracePath) trial.artifacts.localTrace = artifact("local-trace.jsonl");
    try {
      await copyInputs(inputs, workdir);
      const spec = await makeSpec(adapter, trial.requestedModel, workdir, state, options.prompt, environment, options.commands?.[adapter],
        tracePath ? { path: tracePath, requestId: trial.trialId } : undefined);
      if (!versions.has(adapter)) {
        if (adapter === "local") versions.set(adapter, `node ${process.version}; Pi 1.8.0; harness 0.1.0`);
        else {
          const version = await runProcess({ command: spec.command, args: ["--version"], cwd: workdir, env: privateEnvironment(state, environment) }, 5000, signal, 16_384);
          versions.set(adapter, version.exitCode === 0 ? clean(version.stdout.trim()).slice(0, 300) : null);
        }
      }
      trial.version = versions.get(adapter) ?? null;
      progress(`${index + 1}/${options.adapters.length * options.runs} ${adapter} run=${run} model=${trial.requestedModel}`);
      const proc = await runProcess(spec, options.timeoutMs, signal);
      // Parse the unmodified in-memory stream; redact only persisted output, including error strings.
      const parsed = parseEvents(adapter, proc.stdout);
      loggerFailed = parsed.error === TRACE_FAILURE_MESSAGE;
      if (adapter === "opencode" && !proc.timedOut && !proc.interrupted && !proc.truncated && parsed.metrics.sessionIds.length === 1) {
        const sessionId = parsed.metrics.sessionIds[0]!;
        const collected = await runProcess({ ...spec, stdin: "", args: ["session", "export", "--standalone", "--sanitize", sessionId] }, 15_000, signal);
        const accepted = collected.exitCode === 0 && !collected.truncated && applyOpenCodeExport(parsed, collected.stdout, sessionId);
        trial.collection = { durationMs: collected.durationMs, exitCode: collected.exitCode, accepted,
          error: accepted ? null : collected.timedOut ? "Session export timed out" : "Export did not prove complete terminal usage; stream coverage retained" };
        trial.artifacts.sessionExport = artifact("session-export.json");
        await writeFile(join(folder, "session-export.json"), clean(collected.stdout), { mode: 0o600 });
        trial.artifacts.collectionStderr = artifact("session-export.stderr.txt");
        await writeFile(join(folder, "session-export.stderr.txt"), clean(collected.stderr), { mode: 0o600 });
      }
      stdout = clean(proc.stdout); stderr = clean(proc.stderr); answer = clean(parsed.answer);
      trial.metrics = parsed.metrics;
      trial.durationMs = proc.durationMs; trial.firstStdoutMs = proc.firstStdoutMs;
      trial.exitCode = proc.exitCode; trial.signal = proc.signal; trial.outputTruncated = proc.truncated;
      trial.status = proc.interrupted ? "interrupted" : proc.timedOut ? "timeout"
        : proc.exitCode === 0 && parsed.completed && !parsed.error && !proc.truncated && parsed.invalidLines === 0 ? "ok" : "error";
      trial.error = clean(proc.spawnError ?? parsed.error ?? (trial.status === "ok" ? "" : proc.truncated ? "Captured output exceeded limit; metrics incomplete"
        : parsed.invalidLines ? `Invalid JSONL lines: ${parsed.invalidLines}` : `No successful final response (exit=${proc.exitCode})`)) || null;
    } catch (error) { trial.error = clean(error instanceof Error ? error.message : "Adapter failed"); }
    finally {
      if (tracePath) {
        trial.trace = await inspectTrace(tracePath, trial.trialId, loggerFailed);
        if (trial.trace.status === "error") {
          if (trial.status === "ok") trial.status = "error";
          trial.error ??= trial.trace.error;
        }
      }
      await rm(state, { recursive: true, force: true });
    }
    await Promise.all([
      writeFile(join(folder, "events.jsonl"), stdout, { mode: 0o600 }),
      writeFile(join(folder, "stderr.txt"), stderr, { mode: 0o600 }),
      writeFile(join(folder, "answer.txt"), answer, { mode: 0o600 }),
    ]);
    trial.answerSha256 = sha256(answer);
    data.trials.push(trial);
    await save();
    progress(`${adapter}/${run}: ${trial.status} ${(trial.durationMs / 1000).toFixed(2)}s`);
  }
  progress(compactTable(data));
  return data;
}

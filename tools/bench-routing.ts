/** Live, opt-in experiment. No raw model output or task results are persisted. */
import { createAssistantMessageEventStream, normalizeContext, type AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { cpSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createModelAuth } from "../src/model-auth.ts";
import { createModelAccess, DEFAULT_MODEL } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { WorkerRouter } from "../src/routing/router.ts";
import { complexTasks, prepareComplex, gradeComplex, unlimitedTrial, type Grade } from "./routing-complex.ts";
import { gradeNavigation } from "./bench-code/navigation.ts";

if (process.argv[2] !== "--live") throw Error("This benchmark spends model quota. Use --live.");
const unlimited = process.argv[3] === "--unlimited" ? unlimitedTrial(process.argv[4]) : undefined;
const access = createModelAccess({}, await createModelAuth());
await access.initialize();
const shortFeedback = process.argv[3] === "--adaptive-short";
const adaptive = !!unlimited || shortFeedback || process.argv[3] === "--adaptive";
const complex = !!unlimited || process.argv[3] === "--adaptive" || process.argv[3] === "--astra";
const parentSelector = complex || adaptive ? "openai/gpt-6.3-astra" : DEFAULT_MODEL;
const parent = access.resolve(parentSelector);
class MeasuredRouter extends WorkerRouter {
  selectionMs = 0;
  lastRoute?: Awaited<ReturnType<WorkerRouter["select"]>>["routing"];
  override async select(...args: Parameters<WorkerRouter["select"]>) {
    const start = performance.now();
    try {
      const result = await super.select(...args);
      this.lastRoute = result.routing;
      return result;
    } finally {
      this.selectionMs += performance.now() - start;
    }
  }
}
const router = new MeasuredRouter(
  adaptive
    ? { crossProvider: true, exploration: 0, models: { "opencode-go/hy4": { disabled: true } } }
    : complex
      ? { crossProvider: true }
      : {},
);
const cold = performance.now();
const { candidates, view } = await router.catalog(access, parent, "max");
if (!view.data || view.status !== "fresh" || !candidates.length) throw Error("Fresh Arena snapshot required");
const catalog = candidates.map(({ selector, cost, level, scores }) => ({
  selector,
  level,
  cost: Number(cost.toFixed(6)),
  scores: Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, Number(v.toFixed(2))])),
}));
if ((complex || adaptive) && !candidates.some((c) => c.selector === parentSelector))
  throw Error("Astra is missing from the catalog");
console.log(
  JSON.stringify({ parentSelector, revision: view.data.revision, catalog, syncMs: Math.round(performance.now() - cold) }),
);
const repoqa = "tools/bench-code/cases/repoqa-black";
const factory = "showcase/factory/cases/";
const capabilities = "python/octave_capabilities.json";
const tasks: Record<string, string> = complex
  ? complexTasks
  : {
      inventory:
        "Extract the exact names of every async task.* capability in octave_capabilities.json. Write a sorted JSON array of names to answer.json.",
      quicksort:
        "Fix quicksort in target.py to preserve duplicates and return the sorted list. Keep the recursive algorithm and original signature.",
      repoqa: readFileSync(repoqa + "/prompt.txt", "utf8").replace(
        "Do not edit the repository.",
        "Save that code block in answer.md. Do not edit any existing file.",
      ),
      invoice:
        "Refactor receipt in target.py to reuse invoice without duplicate calculation of tax or discount. Preserve signatures, rounding, return types and exact strings.",
      review:
        "Review target.py without editing it. Find a shortest input array of integers from -1,0,1 for which max_sublist_sum fails. Write only that array to answer.json.",
      find_first_in_sorted:
        "Repair find_first_in_sorted in target.py so it terminates, returns the first matching index including duplicates and returns -1 when absent. Preserve logarithmic search and the API.",
    };
function setup(id: string, cwd: string) {
  if (complex) return prepareComplex(id, cwd);
  if (id === "repoqa") return cpSync(repoqa + "/corpus", cwd, { recursive: true });
  if (id === "inventory") return copyFileSync(capabilities, join(cwd, "octave_capabilities.json"));
  copyFileSync(
    factory + (id === "invoice" ? "refactor/invoice" : "quixbugs/" + (id === "review" ? "max_sublist_sum" : id)) + ".py",
    join(cwd, "target.py"),
  );
}
async function check(id: string, cwd: string) {
  const read = (name: string) => readFileSync(join(cwd, name), "utf8");
  try {
    if (id === "repoqa")
      return (await gradeNavigation(read("answer.md"), readFileSync(repoqa + "/gold.json", "utf8"))).status;
    if (id === "inventory") {
      const expected = JSON.parse(readFileSync(capabilities, "utf8"))
        .filter((x: { async: boolean; name: string }) => x.async && x.name.startsWith("task."))
        .map((x: { name: string }) => x.name)
        .sort();
      return isDeepStrictEqual(JSON.parse(read("answer.json")), expected) ? "correct" : "incorrect";
    }
    if (id === "review")
      return isDeepStrictEqual(JSON.parse(read("answer.json")), [-1, 1]) &&
        read("target.py") === readFileSync(factory + "quixbugs/max_sublist_sum.py", "utf8")
        ? "correct"
        : "incorrect";
    const r = spawnSync(resolve(".venv/bin/python"), ["-I", "-B", resolve("showcase/factory/check.py"), id], {
      cwd,
      env: { PATH: "/usr/bin:/bin", HOME: cwd },
      input: read("target.py"),
      encoding: "utf8",
      timeout: 5000,
    });
    return r.status === 0 && JSON.parse(r.stdout).ok ? "correct" : "incorrect";
  } catch {
    return "missing_or_invalid";
  }
}

// One genuine parent selection call. Exactly the same deterministic dispatch cell for each strategy.
async function pick(mission: string, signal: AbortSignal) {
  const content =
    "Pick a worker for this Octave Python agent mission. Maximize task success while minimizing cost and latency. " +
    "Use these Arena percentile proxies and estimated USD for 4k input and 1k output. You may also keep your own model " +
    parentSelector +
    (complex
      ? ". Return only a provider/model selector.\n"
      : " (no unambiguous dated Arena match). Return only a provider/model selector.\n") +
    JSON.stringify({ mission, catalog });
  const stream = await access.stream(
    parent,
    normalizeContext({
      ...(complex ? { systemPrompt: "Select a worker. Reply with exactly one available model selector." } : {}),
      messages: [{ role: "user", content, timestamp: Date.now() }],
    }),
    {
      signal,
      sessionId: randomUUID(),
      ...(complex ? { reasoning: "medium" as const } : {}),
      maxTokens: complex ? 4096 : 2048,
      maxRetries: 0,
    },
  );
  const result = await stream.result();
  const text = result.content
    .flatMap((x) => (x.type === "text" ? [x.text] : []))
    .join("")
    .trim();
  const valid = result.stopReason === "stop" && (text === parentSelector || catalog.some((x) => x.selector === text));
  return { model: valid ? text : parentSelector, valid, cost: result.usage.cost.total };
}

function dispatch(model: Parameters<StreamFn>[0], selector?: string) {
  const code = unlimited ? unlimited.dispatch(selector) : adaptive
    ? `h = await task.spawn()
r = await task.wait(h, timeout=360)
if r.status == "running":
    r = await task.cancel(h)
print(r)`
    : `r = await task.run(${selector ? "model=" + JSON.stringify(selector) : ""})
await task.finish(dict(status='done',artifact=dict(model=r.model,routing=r.routing,status=r.status),checks=[],remaining=[]))`;
  const message: AssistantMessage = {
    role: "assistant",
    model: model.id,
    api: model.api,
    provider: model.provider,
    timestamp: Date.now(),
    stopReason: "toolUse",
    content: [{ type: "toolCall", name: "python_repl", id: "launch", arguments: { code } }],
    usage: {
      input: 0,
      output: 0,
      totalTokens: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
  };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: "done", reason: "toolUse", message });
    stream.end();
  });
  return stream;
}
async function run(id: string, arm: string) {
  const cwd = mkdtempSync(join(tmpdir(), "octave-route-"));
  let workerCost = 0,
    decisionCost = 0,
    decisions = 0,
    mainCost = 0,
    selectionMs = 0,
    workerCalls = 0,
    selected = "",
    first = true,
    valid = true;
  let status = "failure",
    route: unknown,
    outcome = "not_run";
  let grade: Grade | undefined;
  const mission =
    tasks[id]! +
    " Work only in the current directory, offline. Verify your result locally. Submit a short task.finish handoff. Do not delegate.";
  let executionMs = 0;
  let mainId: string | undefined;
  let workerMs: number | undefined;
  let delivered: string | undefined;
  let mainCalls = 0;
  const started = new Date().toISOString();
  let admittedMs: number | undefined, settledMs: number | undefined, workerDurationMs: number | undefined, gradingMs: number | undefined;
  const signal = unlimited?.signal ?? AbortSignal.timeout(adaptive ? 450_000 : complex ? 240_000 : 100_000);
  const start = performance.now();
  try {
    setup(id, cwd);
    router.selectionMs = 0;
    router.lastRoute = undefined;
    const selecting = performance.now();
    const selection = arm === "parent" ? await pick(mission, signal) : undefined;
    if (selection) {
      selectionMs = Math.round(performance.now() - selecting);
      valid = selection.valid;
      decisionCost = selection.cost;
    }
    const stream: StreamFn = async (model, ctx, opts) => {
      if (adaptive && !first && mainId && opts?.sessionId === mainId) {
        if (++mainCalls > 3 && !unlimited) throw Error("Assessment budget exhausted");
        workerMs ??= Math.round(performance.now() - start);
        if (complex && !grade) {
          const grading = performance.now();
          grade = gradeComplex(id, cwd);
          gradingMs = Math.round(performance.now() - grading);
        } else if (!complex && outcome === "not_run") outcome = await check(id, cwd);
        const content =
          "The worker trial is closed. Do not change files, delegate or retry. " +
          "Independent verifier for this delivery: " +
          JSON.stringify(grade ?? outcome) +
          ". Review the handoff r and these results. If eligible, rate the result using the feedback guidance. " +
          "Finish in the same python_repl call with await task.finish(dict(status='done',artifact=dict(model=r.model,routing=r.routing,status=r.status),checks=[],remaining=[]))";
        return access.stream(
          model,
          normalizeContext({ ...ctx, messages: [...ctx.messages, { role: "user", content, timestamp: Date.now() }] }),
          { ...opts, reasoning: "medium" },
        );
      }
      if (!first) return access.stream(model, ctx, opts);
      first = false;
      return dispatch(model, selection?.model);
    };
    const session = await AgentSession.start({ ...access, stream }, parentSelector, signal, {
      cwd,
      maxDepth: 1,
      maxModelCalls: unlimited ? unlimited.maxModelCalls : complex ? 22 : 10,
      resourceDiscovery: "none",
      discovery: false,
      routing: arm === "inherit" ? undefined : router,
      onAgent(agent, key) {
        if (key === "main") mainId = agent.sessionId;
        agent.subscribe((e) => {
          if (e.type !== "message_end" || e.message.role !== "assistant") return;
          // The synthetic launch costs zero. Include any unexpected continuation.
          if (key === "main") mainCost += e.message.usage.cost.total;
          else {
            workerCost += e.message.usage.cost.total;
            workerCalls++;
          }
        });
      },
      onTrace(e) {
        if (e.type === "decision_finished") {
          decisions++;
          decisionCost += (e.usage as { cost: { total: number } } | undefined)?.cost.total ?? 0;
        }
        if (e.type === "agent_settled" && e.agentId !== "main") {
          delivered = String(e.resultStatus ?? e.status);
          settledMs = Math.round(performance.now() - start);
          workerDurationMs = Number(e.durationMs);
        }
        if (e.type === "child_admitted") {
          selected = String(e.model);
          admittedMs = Math.round(performance.now() - start);
        }
      },
    });
    await session.run(mission, signal);
    const result = session.result?.artifact as { routing?: unknown; status: string };
    status = result.status;
    route = result.routing;
    if (!complex && outcome === "not_run") outcome = await check(id, cwd);
  } catch {
    status = signal.aborted ? "timeout" : "failure";
  } finally {
    executionMs = Math.round(performance.now() - start);
    if (complex) {
      try {
        grade ??= gradeComplex(id, cwd);
        outcome = grade.regression && grade.total === grade.passed ? "correct" : "incorrect";
      } catch {
        outcome = "grader_error";
      }
    }
    rmSync(cwd, { recursive: true, force: true });
  }
  console.log(
    JSON.stringify({
      id,
      arm,
      selected,
      ...(unlimited ? { started, finished: new Date().toISOString(), admittedMs, settledMs, workerDurationMs, gradingMs } : {}),
      route: route ?? (arm === "jev" ? router.lastRoute : null),
      valid,
      status,
      outcome,
      grade,
      ...(adaptive
        ? {
            workerMs,
            delivered,
            mainCalls,
            observations: router.lastRoute?.skill
              ? router.history.read(router.lastRoute.skill).map(({ selector, usd, verdict }) => ({ selector, usd, verdict }))
              : [],
          }
        : {}),
      decisions,
      workerCalls,
      executionMs,
      selectionMs: arm === "jev" ? Math.round(router.selectionMs) : selectionMs,
      decisionCost,
      workerCost,
      mainCost,
      usd: workerCost + decisionCost + mainCost,
      ms: Math.round(performance.now() - start),
    }),
  );
}
const arms = unlimited ? [unlimited.arm] : adaptive ? ["jev"] : ["jev", "parent", "inherit"];
for (const [index, id] of Object.keys(tasks).entries()) {
  const subset = process.argv.slice(unlimited ? 5 : complex || adaptive ? 4 : 3);
  if (subset.length && !subset.includes(id)) continue;
  for (let n = 0; n < arms.length; n++) await run(id, arms[(index + n) % arms.length]!);
}

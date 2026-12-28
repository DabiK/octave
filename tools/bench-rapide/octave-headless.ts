// Octave sans interface, dans un conteneur du banc. Même appel à `AgentSession.start` que la commande unique de `src/cli.ts`,
// plus les deux réglages qu'elle n'expose pas : l'effort et la compaction automatique, actifs dans la TUI et la GUI.
import { readFileSync } from "node:fs";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { AgentRunError } from "../../src/agent-run.ts";
import { childLimits, interactiveCompaction, modelRetrySettings, parseSubagentsArgs } from "../../src/cli-options.ts";
import { createModelAccess } from "../../src/models.ts";
import { projectRouter } from "../../src/routing/router.ts";
import { SessionLog } from "../../src/session-log.ts";
import { AgentSession } from "../../src/session.ts";

const [selector, effort, instruction] = process.argv.slice(2);
const relay = process.env.BENCH_RELAY_URL;
if (!selector || !effort || !instruction || !relay) throw new Error("Usage: BENCH_RELAY_URL=... octave-headless.ts provider/model effort instruction.md");

// Octave ne sait pas changer l'adresse d'OpenAI. Seul le transport est redirigé : la requête reste celle qu'il envoie à ChatGPT.
const official = "https://api.openai.com/v1", direct = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith(`${official}/`)) return direct(input, init);
  const target = relay + url.slice(official.length);
  return direct(input instanceof Request ? new Request(target, input) : target, init);
};

const { subagents, maxDepth, compaction } = parseSubagentsArgs([]);
const settings = modelRetrySettings({}, {}, {});
// Sans préfixe « sk- », Pi prépare la requête comme pour une connexion ChatGPT.
const access = createModelAccess({ OPENAI_API_KEY: "bench-relay-placeholder" }, { retry: settings.provider });
await access.initialize();
const log = new SessionLog({ mode: "one-shot", model: selector, subagents, secrets: new Set<string>() });
const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => controller.abort());
let failed = false;
try {
  const session = await AgentSession.start(access, selector, controller.signal, {
    cwd: process.cwd(), resourceDiscovery: "project", subagents, maxDepth, childLimits: childLimits({}), effort: effort as ModelThinkingLevel,
    advisor: "off", routing: subagents === "enabled" ? projectRouter(process.cwd()) : undefined, modelRetry: settings.policy,
    compaction: interactiveCompaction(true, log.directory, compaction ?? "on", {}),
    onTrace: event => log.onTrace(event),
    onAgent: (agent, agentId) => log.onAgent(agent, agentId),
  });
  session.user.connect(() => {}, false);
  process.stdout.write(`${await session.run(readFileSync(instruction, "utf8"), controller.signal)}\n`);
} catch (error) {
  failed = true;
  process.stderr.write(`${error instanceof AgentRunError ? error.message : `Run failed: ${(error as Error)?.name ?? "unknown"}`}\n`);
} finally { log.finish(failed ? "error" : "finished"); }
process.exit(failed ? 1 : 0);

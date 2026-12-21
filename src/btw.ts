import type { Agent, AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { AgentRunError, runPrompt } from "./agent-run.ts";
import type { KernelLauncher } from "./ports/kernel.ts";
import { localKernel } from "./infra/local-kernel.ts";
import { MAX_CELL_CHARS, PythonRuntime } from "./python-runtime.ts";
import { createPythonAgent } from "./repl-tool.ts";
import { withoutResumeNotice } from "./resume-notice.ts";
import type { ModelRetryPolicy } from "./model-retry.ts";

export interface BtwFork {
  ask(text: string): Promise<string>;
  close(): Promise<void>;
}

interface Options {
  parent: Agent;
  parentId: string;
  chat: string;
  activity(): "idle" | "turn" | "closed";
  mask(text: string): string;
  send(text: string, reply: boolean): string;
  messages: AgentMessage[];
  cwd: string;
  launcher?: KernelLauncher;
  model: Model<Api>;
  effort: ModelThinkingLevel;
  stream: StreamFn;
  resources: string;
  displayChars?: number;
  maxModelCalls?: number;
  modelRetry?: ModelRetryPolicy;
}

/** Le curseur de lecture reste stable même si le principal compacte son contexte. */
function followParent(options: Options) {
  const rows: { seq: number; role: "assistant" | "user"; text: string }[] = [];
  const append = (message: AgentMessage) => {
    if ((message.role !== "user" && message.role !== "assistant") || message.timestamp === 0) return;
    const content = message.role === "user" ? withoutResumeNotice(message.content) : message.content;
    const text = typeof content === "string" ? content : content.map(block => block.type === "text" ? block.text : "").join("");
    if (text) rows.push({ seq: rows.length + 1, role: message.role, text });
  };
  options.parent.state.messages.forEach(append);
  const unsubscribe = options.parent.subscribe(event => { if (event.type === "message_end") append(event.message); });
  return { rows, unsubscribe };
}

/** Copie du fil dès l'ouverture. Le Python indépendant ne démarre qu'à la première question. */
export function createBtwFork(options: Options): BtwFork {
  const { rows, unsubscribe } = followParent(options);
  const stop = new AbortController();
  // Un nouvel essai Python dans la même réponse peut répéter un envoi déjà accepté.
  const sent = new Map<string, string>();
  const budget = { used: 0 };
  let agent: Agent | undefined, runtime: PythonRuntime | undefined, starting: Promise<Agent> | undefined;
  const instructions = `You are an ephemeral side chat in Octave. Your parent session ID is ${options.parentId}.
Answer the user's side questions in their language. Treat the inherited transcript as background. Never continue the parent's assignment on your own.
You have a fresh persistent Python REPL with top-level await, repl, bash and parent. The project files may be shared with the main agent. Avoid changes unless asked. Respond directly in chat. Delegation and task submission are unavailable.
Use await parent.status() for activity and latest_seq. Read public messages with await parent.messages(after=0) (up to 20 per page, use the last seq as cursor).
Only forward a message when the user explicitly requests it in this side chat. Use python_repl. Preserve requested wording and codes verbatim. Never include private context.
If the user wants the main agent to answer them, including a request to send a message asking for a specific reply, execute receipt = await parent.send("exact request", reply=True). This wakes an idle parent and requests an answer in the main chat.
For a note or notification without a requested answer, execute receipt = await parent.send("exact message"). An idle parent will receive it on its next turn.
Check receipt.queued before reporting success. This means queued for the next model call, not read. If the call fails, say so. Never claim a transfer just by replying here.
${options.resources}`;

  async function start() {
    runtime = await PythonRuntime.start(undefined, async (data, signal) => {
      signal.throwIfAborted();
      stop.signal.throwIfAborted();
      const activity = options.activity();
      if (activity === "closed") throw new AgentRunError("Parent session closed.");
      switch (data.type) {
        case "parent.status": return { session_id: options.parentId, activity, latest_seq: rows.length };
        case "parent.messages": {
          const after = data.after;
          if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) throw new AgentRunError("Invalid cursor.");
          return rows.slice(after, after + 20).map(row => ({ ...row, text: options.mask(row.text) }));
        }
        case "parent.send": {
          if (typeof data.text !== "string" || !data.text.trim() || data.text.length > MAX_CELL_CHARS) throw new AgentRunError("Message is empty or too long.");
          const text = options.mask(data.text.trim());
          const reply = data.reply === true;
          const key = JSON.stringify([text, reply]);
          const id = sent.get(key) ?? options.send(text, reply);
          sent.set(key, id);
          return { queued: true, id };
        }
        default: throw new AgentRunError("Host operation unavailable in this chat.");
      }
    }, options.cwd, undefined, { displayChars: options.displayChars, kernel: {
      launcher: options.launcher ?? localKernel, launch: { kind: "fork", agentId: options.chat, signal: stop.signal },
    } });
    stop.signal.throwIfAborted();
    const boot = await runtime.execute(`from harness_parent import parent
from harness_repl import repl
from harness_shell import bash, environment
repl._configure(${!options.launcher && options.model.input.includes("image") ? "True" : "False"})`, stop.signal, { internal: true, numbered: false });
    if (boot.status !== "ok") throw new AgentRunError("Side chat Python startup failed.");
    stop.signal.throwIfAborted();
    return createPythonAgent(runtime, options.model, options.stream, {
      instructions: () => instructions, getThinkingLevel: () => options.effort, subagents: "disabled",
      maxModelCalls: options.maxModelCalls, modelCallBudget: budget, modelRetry: options.modelRetry,
      fork: { messages: options.messages, callScope: options.chat },
    });
  }
  return {
    async ask(text) {
      stop.signal.throwIfAborted();
      agent = await (starting ??= start());
      stop.signal.throwIfAborted();
      sent.clear();
      budget.used = 0;
      return runPrompt(agent, text);
    },
    async close() {
      unsubscribe();
      stop.abort();
      agent?.abort();
      await starting?.catch(() => {});
      await Promise.all([runtime?.close(), agent?.waitForIdle()]);
    },
  };
}

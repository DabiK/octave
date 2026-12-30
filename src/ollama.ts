/**
 * Modèles locaux servis par Ollama, par son API native. Son API compatible OpenAI ne convient pas à un agent : elle ignore la fenêtre
 * demandée, reprend celle du serveur (4 000 à 32 000 jetons sur la plupart des machines) et retire le début d'une conversation trop longue sans le dire.
 * Ici, la fenêtre annoncée à Octave est celle qu'Ollama alloue, et un dépassement est une erreur que la compaction sait traiter.
 */
import { randomUUID } from "node:crypto";
import { request as http } from "node:http";
import type { IncomingMessage } from "node:http";
import { request as https } from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { contentText, createAssistantMessageEventStream, getCurrentSystemPrompt, getCurrentTools, resolveTranscript } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, AssistantMessageEventStream, ImageContent, Message, Model, Provider, SimpleStreamOptions, TextContent, ThinkingLevelMap, ToolCall,
  TranscriptContext } from "@earendil-works/pi-ai";
import { clampMaxTokensToContext } from "@earendil-works/pi-ai/api/simple-options";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { AgentRunError } from "./agent-run.ts";

const API = "ollama-chat";
/** Fenêtre demandée par défaut, en jetons : le minimum qu'Ollama conseille pour un agent. La mémoire occupée grandit avec elle. */
export const OLLAMA_CONTEXT = 65_536;
const MIN_CONTEXT = 8192;
const CATALOG_MS = 3000;
/** Attente d'une lecture dont un autre fournisseur peut se passer. */
const SOON_MS = 1000;
const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

export interface OllamaEnvironment { OLLAMA_HOST?: string; OCTAVE_OLLAMA_CONTEXT?: string }

/** Adresse du serveur, lue comme Ollama lit `OLLAMA_HOST` : sans protocole, le port par défaut est 11434. Une adresse d'écoute désigne cette machine. */
export function ollamaUrl(host = ""): string {
  const value = host.trim() || "127.0.0.1", full = /^[a-z]+:\/\//i.test(value);
  const invalid = () => new AgentRunError("OLLAMA_HOST is not a valid address. Use host:port or an http(s) URL without a password.");
  let url: URL;
  try { url = new URL(full ? value : `http://${value.startsWith(":") ? "127.0.0.1" : ""}${value}`); } catch { throw invalid(); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw invalid();
  if (["0.0.0.0", "[::]"].includes(url.hostname)) url.hostname = "127.0.0.1";
  if (!full && !/:\d+(\/|$)/.test(value)) url.port = "11434";
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

function contextWindow(value = ""): number {
  if (!value.trim()) return OLLAMA_CONTEXT;
  const tokens = Number(value);
  if (!Number.isSafeInteger(tokens) || tokens < MIN_CONTEXT) throw new AgentRunError(`OCTAVE_OLLAMA_CONTEXT expects an integer from ${MIN_CONTEXT}.`);
  return tokens;
}

/** `node:http` plutôt que `fetch`, qui abandonne après cinq minutes sans en-tête : lire une longue conversation peut en prendre plus sur une machine modeste. */
function send(url: string, body?: unknown, signal?: AbortSignal): Promise<IncomingMessage> {
  const target = new URL(url), payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    (target.protocol === "https:" ? https : http)(target, { method: payload === undefined ? "GET" : "POST", agent: false, ...(signal ? { signal } : {}),
      headers: payload === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } }, resolve)
      .on("error", reject).end(payload);
  });
}

async function text(response: IncomingMessage): Promise<string> {
  let value = "";
  for await (const chunk of response.setEncoding("utf8")) value += chunk;
  return value;
}

async function json(url: string, body: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
  const response = await send(url, body, signal), value = await text(response);
  if (response.statusCode !== 200) throw new Error(`Ollama error (${response.statusCode})`);
  return JSON.parse(value);
}

interface Installed { name: string; digest?: string; remote_host?: string }
interface Card { capabilities?: string[]; model_info?: Record<string, unknown>; thinking?: { values?: unknown[] } }

/** Niveaux que le modèle déclare. Un modèle qui n'a qu'un interrupteur propose « off » et « medium ». */
function thinking({ capabilities = [], thinking }: Card): Pick<Model<Api>, "reasoning" | "thinkingLevelMap"> {
  const values = thinking?.values ?? (capabilities.includes("thinking") ? [true, false] : []);
  const named = LEVELS.some(level => values.includes(level));
  if (!named && !values.includes(true)) return { reasoning: false };
  const map: ThinkingLevelMap = { off: values.includes(false) ? "off" : null };
  for (const level of LEVELS) map[level] = (named ? values.includes(level) : level === "medium") ? level : null;
  return { reasoning: true, thinkingLevelMap: map };
}

export interface Ollama {
  readonly provider: Provider;
  /** Relit les modèles installés. Rend ce qui l'en empêche, ou rien ; la dernière liste lue est gardée. */
  refresh(signal?: AbortSignal): Promise<string | undefined>;
  /** Comme `refresh`, sans retenir les autres fournisseurs : une adresse muette est attendue une seconde, puis relue sans attendre tant qu'elle se tait. */
  refreshSoon(signal?: AbortSignal): Promise<void>;
  /** Raison pour laquelle aucun modèle ne peut conduire un agent, d'après la dernière lecture. */
  empty(): string | undefined;
  /** Raison pour laquelle ce modèle ne peut pas servir, d'après la dernière lecture. Rien tant qu'Ollama n'a pas répondu. */
  refusal(id: string): string | undefined;
  /** Le modèle installé, ou sa description minimale : un modèle local choisi reste choisi quand Ollama est éteint. */
  model(id: string): Model<Api>;
}

export function createOllama(environment: OllamaEnvironment): Ollama {
  const host = environment.OLLAMA_HOST?.trim();
  let address = "", window = OLLAMA_CONTEXT, invalid: string | undefined;
  // Un réglage illisible n'empêche que d'utiliser Ollama.
  try { address = ollamaUrl(host); window = contextWindow(environment.OCTAVE_OLLAMA_CONTEXT); } catch (error) { invalid = (error as Error).message; }
  /** Dernière lecture : les modèles utilisables, et les autres. */
  let known: { models: Model<Api>[]; unfit: Set<string> } | undefined;
  /** Fiches déjà lues, valables tant que l'empreinte du modèle ne change pas. */
  let cards = new Map<string, Card>();
  /** La dernière lecture n'a rien reçu dans le délai : machine en veille ou réseau filtré. Un Ollama éteint refuse aussitôt. */
  let silent = false;

  const describe = ({ name, remote_host: remote }: Installed, card: Card = {}): Model<Api> => {
    const limit = Object.entries(card.model_info ?? {}).find(([key]) => key.endsWith(".context_length"))?.[1];
    const size = typeof limit === "number" && limit > 0 ? Math.min(limit, window) : window;
    // Un modèle « cloud » passe par Ollama mais s'exécute ailleurs : son nom le dit.
    const elsewhere = remote && URL.canParse(remote) ? new URL(remote).hostname : remote;
    return { id: name, name: elsewhere ? `${name} (runs on ${elsewhere})` : name, api: API, provider: "ollama", baseUrl: address, ...thinking(card),
      input: card.capabilities?.includes("vision") ? ["text", "image"] : ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: size, maxTokens: size };
  };
  const find = (id: string) => known?.models.find(model => model.id === id || model.id === `${id}:latest`);

  return {
    provider: {
      id: "ollama", name: "Ollama", baseUrl: address, chatApis: [API],
      auth: { apiKey: { name: "Ollama server", login: async () => ({ type: "api_key" }),
        resolve: async ({ credential }) => credential || host ? { auth: {}, source: "Ollama" } : undefined } },
      getModels: () => known?.models ?? [], stream: (model, context, options) => streamOllama(model, context, options as SimpleStreamOptions), streamSimple: streamOllama,
    },
    async refresh(signal) {
      if (invalid) return invalid;
      const limit = AbortSignal.any([AbortSignal.timeout(CATALOG_MS), ...(signal ? [signal] : [])]);
      try {
        const installed = (await json(`${address}/api/tags`, undefined, limit)).models as Installed[];
        const read = new Map(await Promise.all(installed.map(async ({ name, digest }) => {
          const key = `${name} ${digest}`;
          // Une fiche illisible n'écarte que son modèle.
          const card: Card = cards.get(key) ?? await json(`${address}/api/show`, { model: name }, limit).catch((): Card => { limit.throwIfAborted(); return {}; });
          return [key, card] as const;
        })));
        cards = new Map([...read].filter(([, card]) => card.capabilities));
        const fit = ({ name, digest }: Installed) => ["completion", "tools"].every(need => read.get(`${name} ${digest}`)!.capabilities?.includes(need));
        // Un modèle inchangé reste le même objet : une session voit ainsi quand le sien a changé.
        const current = (model: Model<Api>) => known?.models.find(item => isDeepStrictEqual(item, model)) ?? model;
        // Les modèles de cette machine d'abord : une interface propose le premier, qui ne doit pas envoyer la conversation ailleurs.
        const usable = installed.filter(fit).sort((a, b) => Number(!!a.remote_host) - Number(!!b.remote_host));
        known = { models: usable.map(item => current(describe(item, read.get(`${item.name} ${item.digest}`)))), unfit: new Set(installed.filter(item => !fit(item)).map(({ name }) => name)) };
        silent = false;
      } catch {
        signal?.throwIfAborted();
        silent = limit.aborted;
        return `Ollama does not answer at ${address}. Start it, then try again.`;
      }
    },
    async refreshSoon(signal) {
      let done = false;
      const reading = this.refresh(signal).catch(() => {}).finally(() => { done = true; });
      if (!silent) {
        await Promise.race([reading, sleep(SOON_MS, undefined, { ref: false })]);
        if (!done) silent = true;
      }
      signal?.throwIfAborted();
    },
    empty: () => known?.models.length ? undefined : "Ollama has no installed model that can call tools, which Octave needs. Install one from https://ollama.com/search?c=tools, then try again.",
    refusal(id) {
      if (invalid) return invalid;
      if (!known || find(id)) return;
      return known.unfit.has(id) || known.unfit.has(`${id}:latest`) ? `${id} cannot call tools, which Octave needs. Choose another Ollama model.`
        : `${id} is not installed in Ollama. Run: ollama pull ${id}`;
    },
    model: id => find(id) ?? describe({ name: id }),
  };
}

const images = (content: readonly { type: string }[]) => (content as (TextContent | ImageContent)[]).flatMap(block => block.type === "image" ? [block.data] : []);

function toOllamaMessages(messages: Message[]): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  // Les images d'un résultat d'outil suivent dans un message de la personne, comme Pi le fait pour les API compatibles OpenAI.
  let attached: string[] = [];
  const attach = () => { if (attached.length) result.push({ role: "user", content: "Attached image(s) from tool result:", images: attached }); attached = []; };
  for (const message of messages) {
    if (message.role === "toolResult") {
      const own = images(message.content);
      attached.push(...own);
      result.push({ role: "tool", tool_name: message.toolName, tool_call_id: message.toolCallId, content: contentText(message.content, "\n") || (own.length ? "(see attached image)" : "(no tool output)") });
      continue;
    }
    attach();
    if (message.role === "user") {
      const own = typeof message.content === "string" ? [] : images(message.content);
      result.push({ role: "user", content: contentText(message.content, "\n"), ...(own.length ? { images: own } : {}) });
    } else if (message.role === "assistant") {
      const thoughts = message.content.flatMap(block => block.type === "thinking" ? [block.thinking] : []).join("\n");
      const calls = message.content.flatMap(block => block.type === "toolCall" ? [{ id: block.id, function: { name: block.name, arguments: block.arguments } }] : []);
      result.push({ role: "assistant", content: message.content.flatMap(block => block.type === "text" ? [block.text] : []).join(""), ...(thoughts ? { thinking: thoughts } : {}), ...(calls.length ? { tool_calls: calls } : {}) });
    }
  }
  attach();
  return result;
}

/** `think` d'un appel : le niveau du modèle, `true` ou `false` pour un simple interrupteur, absent quand le modèle ne le règle pas. */
function think(model: Model<Api>, level: SimpleStreamOptions["reasoning"]): string | boolean | undefined {
  const map = model.thinkingLevelMap;
  if (!model.reasoning || !map) return;
  if (!level) return map.off ? false : undefined;
  return LEVELS.filter(item => map[item]).length > 1 ? map[level] ?? undefined : true;
}

interface Part {
  message?: { content?: string; thinking?: string; tool_calls?: { id?: string; function: { name: string; arguments?: ToolCall["arguments"] } }[] };
  error?: string; done?: boolean; done_reason?: string; prompt_eval_count?: number; prompt_eval_cached_count?: number; eval_count?: number;
}

/** Une valeur JSON par ligne. */
async function* parts(response: IncomingMessage): AsyncGenerator<Part> {
  let rest = "";
  for await (const chunk of response.setEncoding("utf8")) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines) if (line.trim()) yield JSON.parse(line);
  }
  // Une dernière ligne incomplète est une coupure : l'appelant la reconnaît à la réponse sans fin.
  try { if (rest.trim()) yield JSON.parse(rest); } catch { /* Voir ci-dessus. */ }
}

/** Échec dit par Ollama. Le dépassement prend les mots que Pi reconnaît : ceux d'Ollama changent selon sa version et le moteur du modèle. */
function failure(reason: string, status?: number): Error {
  const overflow = /(exceeds|longer than) .*context (length|size)|context size has been exceeded/i.test(reason) ? "prompt too long; exceeded context length: " : "";
  return new Error(`Ollama error${status ? ` (${status})` : ""}: ${overflow}${reason.slice(0, 1000)}`);
}

function streamOllama(model: Model<Api>, context: TranscriptContext, options: SimpleStreamOptions = {}): AssistantMessageEventStream {
  const events = createAssistantMessageEventStream();
  const output: AssistantMessage = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, stopReason: "pending", timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const last = () => output.content.length - 1;
  const close = () => {
    const block = output.content.at(-1);
    if (block?.type === "text") events.push({ type: "text_end", contentIndex: last(), content: block.text, partial: output });
    if (block?.type === "thinking") events.push({ type: "thinking_end", contentIndex: last(), content: block.thinking, partial: output });
  };
  const append = (type: "text" | "thinking", delta: string) => {
    if (output.content.at(-1)?.type !== type) {
      close();
      output.content.push(type === "text" ? { type, text: "" } : { type, thinking: "" });
      events.push({ type: `${type}_start`, contentIndex: last(), partial: output });
    }
    const block = output.content.at(-1)!;
    if (block.type === "text") block.text += delta;
    if (block.type === "thinking") block.thinking += delta;
    events.push({ type: `${type}_delta`, contentIndex: last(), delta, partial: output });
  };

  void (async () => {
    const { messages } = resolveTranscript(context, false), tools = getCurrentTools(messages), system = getCurrentSystemPrompt(messages);
    let payload: unknown = {
      // Sans `shift: false`, certains modèles oublient le début de la conversation quand la fenêtre se remplit pendant leur réponse.
      model: model.id, stream: true, truncate: false, shift: false,
      messages: [...(system ? [{ role: "system", content: system }] : []), ...toOllamaMessages(transformMessages(messages.filter(message => message.role !== "system"), model))],
      ...(tools.length ? { tools: tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } })) } : {}),
      think: think(model, options.reasoning),
      // La sortie est bornée à la place restante, estimée par Pi.
      options: { ...options.samplingParams, num_ctx: model.contextWindow, num_predict: clampMaxTokensToContext(model, context, options.maxTokens ?? model.maxTokens),
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }) },
    };
    payload = await options.onPayload?.(payload, model) ?? payload;
    const response = await send(`${model.baseUrl}/api/chat`, payload, options.signal);
    const status = response.statusCode ?? 0;
    await options.onResponse?.({ status, headers: Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name, String(value)])) }, model);
    if (status !== 200) {
      const body = await text(response);
      let reason = body;
      try { reason = String(JSON.parse(body).error ?? body); } catch { /* Corps qui n'est pas du JSON : cité tel quel. */ }
      throw failure(reason, status);
    }
    events.push({ type: "start", partial: output });
    let finished: string | undefined;
    for await (const part of parts(response)) {
      await options.onProviderStreamEvent?.(part, model);
      if (part.error) throw failure(part.error);
      if (part.message?.thinking) append("thinking", part.message.thinking);
      if (part.message?.content) append("text", part.message.content);
      for (const { id, function: { name, arguments: input = {} } } of part.message?.tool_calls ?? []) {
        close();
        const toolCall: ToolCall = { type: "toolCall", id: id || `call_${randomUUID()}`, name, arguments: input };
        output.content.push(toolCall);
        events.push({ type: "toolcall_start", contentIndex: last(), partial: output });
        events.push({ type: "toolcall_delta", contentIndex: last(), delta: JSON.stringify(input), partial: output });
        events.push({ type: "toolcall_end", contentIndex: last(), toolCall, partial: output });
      }
      if (!part.done) continue;
      const { prompt_eval_count: prompt = 0, prompt_eval_cached_count: cached = 0, eval_count: generated = 0 } = part;
      Object.assign(output.usage, { input: Math.max(0, prompt - cached), cacheRead: cached, output: generated, totalTokens: prompt + generated });
      finished = part.done_reason ?? "stop";
    }
    if (finished === undefined) throw new Error("Ollama stream ended before the response was complete: connection lost");
    close();
    const reason = finished === "length" ? "length" : output.content.some(block => block.type === "toolCall") ? "toolUse" : "stop";
    output.stopReason = reason;
    events.push({ type: "done", reason, message: output });
  })().catch((error: unknown) => {
    const reason = options.signal?.aborted ? "aborted" : "error";
    output.stopReason = reason;
    // Une panne du réseau porte un code, et parfois un message vide ou « aborted », que Pi ne sait pas classer.
    const { code, message } = error as NodeJS.ErrnoException;
    output.errorMessage = typeof code === "string" && reason === "error" ? `Ollama connection lost (${code})` : message;
    events.push({ type: "error", reason, error: output });
  }).finally(() => events.end());
  return events;
}

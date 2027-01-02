// Importé uniquement après le consentement. Le SDK possède le protocole et les transports.
import { isDeepStrictEqual } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { localTransport } from "./stdio.ts";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema, ErrorCode, ListToolsResultSchema, McpError, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { AgentRunError } from "../agent-run.ts";
import { maskCredentialPatterns } from "../secrets.ts";
import { argumentsFor, convertTools, prose } from "./schema.ts";
import { namesSecret, type Draft } from "./config.ts";
import type { PluginImage, PluginTool } from "./types.ts";
import type { Listing } from "./catalog.ts";
import { documentationExcerpt, documentationTools } from "./documentation.ts";
import { ConnectionLost, KeyRefused, ReviewRequired, SignInRequired, ToolFailure } from "./failure.ts";
import { demoServer } from "./notes.ts";

/** Ce qui est réellement lancé ou joint, une fois les valeurs fournies. */
export interface Launch { command?: string; args: string[]; cwd?: string; url?: string; path?: string; /** Premier téléchargement d'un paquet. */ installing?: boolean;
  /** Le jeton est une clé collée par la personne, pas un compte. */ key?: boolean;
  /** Jeton du compte. Avec `refused`, le serveur vient de refuser celui-ci : en obtenir un autre, ou rien. */ token?: (refused?: string) => Promise<string | undefined> }
export interface Answer { text: string[]; images?: PluginImage[]; truncated?: true }

const maxReply = 16 * 1024 * 1024, maxText = 200_000, maxImages = 8 * 1024 * 1024, maxPages = 20, installMs = 180_000;
/** Ce que la personne a accepté : nom, arguments et nature. Une légende reformulée ne change pas l'accord. */
export const shape = (tool: PluginTool) => [tool.original, tool.name, !!tool.writes, tool.fields.map(f => [f.original, f.name, f.type, f.required, f.choices ?? null])];

/** Texte affichable : ni séquence de terminal, ni caractère de contrôle, ni valeur privée connue. */
export function readable(text: string, secrets: readonly string[]): string {
  let value = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r\n?/g, "\n").replace(/[\p{Cs}\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, "");
  for (const secret of secrets) if (secret) value = value.replaceAll(secret, "[REDACTED]");
  return maskCredentialPatterns(value);
}

/** Garder tout ce qui est lisible. Un contenu trop long est coupé, une image reste disponible à côté du texte. */
function answer(result: CallToolResult, secrets: readonly string[]): Answer {
  const text: string[] = [], images: PluginImage[] = [];
  let room = maxText, pictures = maxImages, truncated = false;
  const add = (value: string) => {
    const clean = readable(value, secrets);
    if (clean.length > room) truncated = true;
    if (room > 0 || !clean) text.push(clean.slice(0, room));
    room = Math.max(0, room - clean.length);
  };
  for (const item of result.content) {
    if (item.type === "text") add(item.text);
    else if (item.type === "image" || item.type === "audio") {
      const size = `${item.mimeType}, ${Math.ceil(item.data.length * 3 / 4096)} KB`;
      if (item.data.length > pictures) { truncated = true; add(`[${item.type} not kept: ${size}]`); continue; }
      pictures -= item.data.length;
      images.push({ type: item.mimeType, data: item.data });
      add(`[${item.type} in images[${images.length - 1}]: ${size}, base64 in .data]`);
    } else if (item.type === "resource") add("text" in item.resource ? item.resource.text : `[file ${item.resource.uri}: ${item.resource.mimeType ?? "binary"}]`);
    else if (item.type === "resource_link") add(`${item.name}: ${item.uri}`);
  }
  if (!result.content.length && result.structuredContent) add(JSON.stringify(result.structuredContent));
  return { text, ...(images.length ? { images } : {}), ...(truncated ? { truncated: true as const } : {}) };
}

/** Ce qu'un service répond en refusant un appel : souvent une réponse MCP ordinaire, parfois une erreur JSON. */
function refusal({ message }: Error): string {
  try {
    const { result, error } = JSON.parse(message.slice(message.indexOf("{"))) as { result?: { content?: { text?: unknown }[] }; error?: { message?: unknown } }, said = result?.content?.[0]?.text ?? error?.message;
    return typeof said === "string" ? said : "";
  } catch { return ""; }
}
const timedOut = (error: unknown) => error instanceof McpError && error.code === ErrorCode.RequestTimeout || error instanceof DOMException && error.name === "TimeoutError";

/** Une phrase utile pour la personne. Le message d'origine peut contenir une valeur privée : il est nettoyé et borné. */
function explain(error: unknown, { label, timeout, host, output, secrets, keyed, saved, starting }: { /** Ce que la personne a déjà donné. */ saved?: "key" | "sign-in"; starting?: boolean; label: string; timeout: number; host?: string; output?: string; secrets: readonly string[]; /** La configuration fournit déjà une clé : écrite dans le fichier, ou demandée à la personne. */ keyed?: "written" | "asked" }): Error {
  if (error instanceof AgentRunError) return error;
  const short = (value: string) => prose(readable(value, secrets), 400);
  if (error instanceof StreamableHTTPError) {
    const { code } = error, reason = code === 403 && saved === "sign-in" ? short(refusal(error)) : "", why = reason && ` It said: ${reason}`;
    if (code === 401 && keyed) return new KeyRefused(`${host} refused the key you gave. Check it, then ${keyed === "asked" ? "enter it again" : "set up this plugin again"}.`);
    if (code === 401 && saved) return new SignInRequired(`${host} did not accept the ${saved} saved here. ${saved === "key" ? "Check the key, then paste it again." : "Sign in again."}`);
    if (code === 403 && saved && starting) return new SignInRequired(`${host} refused access with this ${saved}.${why} Check its permissions, or use another one.`);
    // Le compte est bon, mais pas pour cet appel : se reconnecter n'y changerait rien.
    if (code === 403 && saved === "sign-in") return new ToolFailure(`${host} refused this request with your account.${why || " Check what you allowed there."}`);
    if (code === 401) return new SignInRequired(`${host} asks you to sign in or to provide a key.`);
    if (code === 403) return new (keyed && starting ? KeyRefused : AgentRunError)(`${host} refused access. Check your key and its permissions.`);
    if (code === 404 || code === 405) return new AgentRunError(`There is no MCP server at this address on ${host}. Check the address given by the publisher.`);
    return new AgentRunError(`${host} answered with an error${code && code > 0 ? ` (HTTP ${code})` : ""}. Try again later.`);
  }
  if (timedOut(error))
    return new AgentRunError(`${label} did not answer within ${Math.round(timeout / 1000)} seconds.`);
  const said = output && short(output.trim().split("\n").filter(line => !/^\s*at /.test(line)).slice(-6).join(" "));
  if (output !== undefined) return new AgentRunError(`${label} stopped while starting.${said ? ` It said: ${said}` : ""}`);
  if (error instanceof McpError) return new AgentRunError(`${label} refused the connection: ${short(error.message)}`);
  if (host) return new AgentRunError(`Octave could not reach ${host}. Check the address and your connection.`);
  return new AgentRunError(`${label} could not start.`);
}

export async function connect(draft: Draft | undefined, values: Record<string, string>, secrets: string[], signal: AbortSignal, closed: () => void, docs?: Listing, launch?: Launch) {
  if (docs && (draft?.review.url !== docs.url || draft.id !== docs.id || Object.keys(values).length || secrets.length ||
      !isDeepStrictEqual(draft.review.allowedTools, docs.tools))) throw new Error("Invalid documentation preset.");
  const client = new Client({ name: "octave", version: "1" });
  const view = draft?.review, timeout = view?.timeoutMs ?? 3000, label = draft?.label ?? "This server";
  const target = launch ?? { command: view?.command, args: view?.args ?? [], cwd: view?.cwd, url: view?.url };
  const local = !draft ? demoServer() : undefined;
  let http: StreamableHTTPClientTransport | undefined, program: ReturnType<typeof localTransport> | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    if (http?.sessionId) await http.terminateSession().catch(() => {});
    await Promise.allSettled([client.close(), local?.close()]);
  })();
  const options = (ms = timeout) => ({ timeout: ms, signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) });
  const keyed = view?.inputs.some(namesSecret) ? "asked" as const : Object.keys(values).some(namesSecret) ? "written" as const : undefined;
  const saved = target.token && (target.key ? "key" as const : "sign-in" as const);
  const outside = (error: unknown) => error instanceof StreamableHTTPError && (error.code === 401 || error.code === 403);
  const late = (tool: PluginTool) => new ToolFailure(`${label} did not finish ${tool.name} within ${Math.round(timeout / 1000)} seconds. It may still be running there. The plugin stays connected.`);
  const host = target.url ? new URL(target.url).host : undefined;
  const list = async () => {
    // listTools() compilerait les outputSchema du serveur avant notre validation.
    const tools: Tool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page === 0 || cursor !== undefined; page++) {
      if (page === maxPages) throw new AgentRunError(`${label} publishes too many tools.`);
      const result = await client.request({ method: "tools/list", ...(cursor === undefined ? {} : { params: { cursor } }) }, ListToolsResultSchema, options());
      if (docs && result.nextCursor !== undefined) throw new Error("Pagination unsupported.");
      tools.push(...result.tools); cursor = result.nextCursor;
    }
    return docs ? { tools: documentationTools(docs, tools), skipped: [] } : convertTools(tools, secrets, view?.allowedTools);
  };
  try {
    signal.throwIfAborted();
    client.onclose = closed;
    if (local) {
      const [front, back] = InMemoryTransport.createLinkedPair();
      await local.connect(back);
      await client.connect(front, options());
    } else if (view?.transport === "stdio" && target.command) {
      program = localTransport(target.command, target.args, target.cwd ?? "/", { ...(target.path ? { PATH: target.path } : {}), ...values });
      await client.connect(program, options(target.installing ? Math.max(timeout, installMs) : timeout));
    } else if (view?.transport === "http" && target.url) {
      const address = new URL(target.url);
      http = new StreamableHTTPClientTransport(address, {
        requestInit: { headers: values },
        fetch: async (url, init) => {
          if (String(url) !== address.href) throw new Error("Unapproved URL.");
          const stop = init?.method === "DELETE" ? AbortSignal.timeout(1500) : AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
          const send = (bearer?: string) => {
            const headers = new Headers(init?.headers);
            if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
            return fetch(address, { ...init, headers, redirect: "error", credentials: "omit", signal: init?.signal ? AbortSignal.any([init.signal, stop]) : stop });
          };
          const bearer = await target.token?.();
          let response = await send(bearer);
          if (response.status === 401 && bearer) {
            // Refusé avant d'être traité : le même envoi peut repartir avec un jeton neuf.
            const fresh = await target.token!(bearer);
            if (fresh) { await response.body?.cancel(); response = await send(fresh); }
          }
          if (!response.body) return response;
          // Borne sur le flux déjà décompressé, avant la lecture JSON/texte du SDK (y compris les erreurs).
          let bytes = 0;
          const limited = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              bytes += chunk.byteLength;
              if (bytes > maxReply) throw new Error("Oversized MCP response.");
              controller.enqueue(chunk);
            },
          }));
          return new Response(limited, { status: response.status, headers: response.headers });
        },
        reconnectionOptions: { initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1, maxRetries: 0 },
      });
      await client.connect(http, options());
    } else throw new Error("Unknown transport.");
    const { tools, skipped } = await list();
    if (!tools.length) throw new AgentRunError(skipped.length ? `${label} has no tool that Octave can use yet.` : `${label} publishes no tools.`);
    const info = client.getServerVersion();
    return { tools, skipped, version: prose(info?.version, 40), close, async call(tool: PluginTool, args: unknown, current: () => boolean): Promise<Answer> {
      const input = argumentsFor(tool, args);
      if (secrets.some(secret => JSON.stringify(input).includes(secret))) throw new ToolFailure("Do not include credentials in arguments.");
      const { tools: listed } = await list().catch(error => {
        if (error instanceof AgentRunError || signal.aborted || !current()) throw error;
        if (outside(error)) throw explain(error, { label, timeout, host, secrets, keyed, saved });
        throw timedOut(error) ? new ToolFailure(`${label} did not answer within ${Math.round(timeout / 1000)} seconds. ${tool.name} was not run.`) : new ConnectionLost(false);
      });
      const now = listed.find(item => item.original === tool.original);
      if (!current()) throw new Error("Interrupted.");
      // Ne jamais réinterpréter un accord avec une nouvelle signature ou un autre nom.
      if (!now || !isDeepStrictEqual(shape(now), shape(tool))) throw new ReviewRequired(`${label} changed ${tool.name}. Review it in Plugins before using it again.`);
      if (docs?.id === "openai_docs") input.limit = 2;
      let result: CallToolResult;
      try { result = await client.request({ method: "tools/call", params: { name: tool.original, arguments: input } }, CallToolResultSchema, options()) as CallToolResult; }
      catch (error) {
        if (timedOut(error)) throw late(tool);
        if (error instanceof AgentRunError) throw error;
        if (outside(error)) throw explain(error, { label, timeout, host, secrets, keyed, saved });
        if (error instanceof McpError && error.code !== ErrorCode.ConnectionClosed) throw new ToolFailure(`${label} refused ${tool.name}: ${prose(readable(error.message, secrets), 2000)}`);
        if (signal.aborted || !current()) throw error;
        throw new ConnectionLost(true);
      }
      if (!current()) throw new Error("Interrupted.");
      if (docs) {
        const [item, ...rest] = result.content;
        if (result.isError || rest.length || item?.type !== "text") throw new ToolFailure("Expected one documentation response.");
        if (item.text.length > 65536 || readable(item.text, []) !== item.text.replace(/\r\n?/g, "\n")) throw new ToolFailure("Unsafe text.");
        return { text: [documentationExcerpt(docs, item.text)] };
      }
      const reply = answer(result, secrets);
      if (result.isError) throw new ToolFailure(`${label} could not run ${tool.name}: ${prose(reply.text.join(" "), 2000) || "no details."}`);
      return reply;
    } };
  } catch (error) {
    const output = program?.output();
    await close();
    signal.throwIfAborted();
    throw explain(error, { label, timeout: target.installing ? Math.max(timeout, installMs) : timeout, host, secrets, keyed, saved, starting: true, ...(program ? { output } : {}) });
  }
}

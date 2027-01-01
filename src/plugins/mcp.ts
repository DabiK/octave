// Importé uniquement après le consentement. Le SDK possède le protocole et les transports.
import { isDeepStrictEqual } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { localTransport } from "./stdio.ts";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListToolsResultSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { maskCredentialPatterns } from "../secrets.ts";
import { argumentsFor, convertTools } from "./schema.ts";
import type { Draft } from "./config.ts";
import type { PluginTool } from "./types.ts";
import type { Listing } from "./catalog.ts";
import { documentationExcerpt, documentationTools } from "./documentation.ts";
import { demoServer } from "./notes.ts";

export async function connect(draft: Draft | undefined, values: Record<string, string>, secrets: string[], signal: AbortSignal, revoke: () => void, docs?: Listing) {
  if (docs && (draft?.review.url !== docs.url || draft.id !== docs.id || Object.keys(values).length || secrets.length ||
      !isDeepStrictEqual(draft.review.allowedTools, docs.tools))) throw new Error("Invalid documentation preset.");
  const client = new Client({ name: "octave", version: "1" });
  const view = draft?.review, timeout = view?.timeoutMs ?? 3000;
  const local = !draft ? demoServer() : undefined;
  let http: StreamableHTTPClientTransport | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    if (http?.sessionId) await http.terminateSession().catch(() => {});
    await Promise.allSettled([client.close(), local?.close()]);
  })();
  const options = () => ({ timeout, signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) });
  const list = async () => {
    // listTools() compilerait les outputSchema du serveur avant notre validation.
    const result = await client.request({ method: "tools/list" }, ListToolsResultSchema, options());
    if (result.nextCursor !== undefined) throw new Error("Pagination unsupported.");
    const tools = docs ? documentationTools(docs, result.tools) : convertTools(result.tools, secrets, view?.allowedTools);
    if (!tools.length) throw new Error("No read-only tools.");
    return tools;
  };
  try {
    signal.throwIfAborted();
    client.onclose = revoke;
    client.setNotificationHandler(ToolListChangedNotificationSchema, revoke);
    if (local) {
      const [front, back] = InMemoryTransport.createLinkedPair();
      await local.connect(back);
      await client.connect(front, options());
    } else if (view?.transport === "stdio" && view.command) {
      const transport = localTransport(view.command, view.args, view.cwd ?? "/", values);
      await client.connect(transport, options());
    } else if (view?.transport === "http" && view.url) {
      const target = new URL(view.url);
      http = new StreamableHTTPClientTransport(target, {
        requestInit: { headers: values },
        fetch: async (url, init) => {
          if (String(url) !== target.href) throw new Error("Unapproved URL.");
          const stop = init?.method === "DELETE" ? AbortSignal.timeout(1500) : AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
          const response = await fetch(target, { ...init, redirect: "error", credentials: "omit", signal: init?.signal ? AbortSignal.any([init.signal, stop]) : stop });
          if (!response.body) return response;
          // Borne sur le flux déjà décompressé, avant la lecture JSON/texte du SDK (y compris les erreurs).
          let bytes = 0;
          const limited = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              bytes += chunk.byteLength;
              if (bytes > 512 * 1024) { revoke(); throw new Error("Oversized MCP response."); }
              controller.enqueue(chunk);
            },
          }));
          return new Response(limited, { status: response.status, headers: response.headers });
        },
        reconnectionOptions: { initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1, maxRetries: 0 },
      });
      await client.connect(http, options());
    } else throw new Error("Unknown transport.");
    const tools = await list();
    return { tools, close, async call(tool: PluginTool, args: unknown, current: () => boolean) {
      const input = argumentsFor(tool, args);
      if (secrets.some(secret => JSON.stringify(input).includes(secret))) throw new Error("Private argument.");
      // Ne jamais réinterpréter un accord avec une nouvelle signature ou un autre nom.
      if (!isDeepStrictEqual(await list(), tools) || !current()) throw new Error("Review required.");
      if (docs?.id === "openai_docs") input.limit = 2;
      const result = await client.callTool({ name: tool.original, arguments: input }, undefined, options());
      if (result.isError || !Array.isArray(result.content) || result.content.length > 20 || !current()) throw new Error("Invalid result.");
      const checked = (text: string, limit: number) => {
        if (text.length > limit || /[\p{Cf}\p{Cs}\x00-\x08\x0b-\x1f\x7f-\x9f]/u.test(text) ||
            secrets.some(secret => text.includes(secret)) || maskCredentialPatterns(text) !== text) throw new Error("Unsafe text.");
        return text;
      };
      if (docs && result.content.length !== 1) throw new Error("Expected one documentation response.");
      return result.content.map(item => {
        if (item.type !== "text" || typeof item.text !== "string") throw new Error("Unsafe text.");
        const text = docs ? documentationExcerpt(docs, checked(item.text, 65536)) : item.text;
        return checked(text, 2000);
      });
    } };
  } catch (error) { await close(); throw error; }
}

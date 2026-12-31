// Importé uniquement après le consentement. Le SDK possède le protocole et les transports.
import { isDeepStrictEqual } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListToolsResultSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { maskCredentialPatterns } from "../secrets.ts";
import { argumentsFor, convertTools } from "./schema.ts";
import type { Draft } from "./config.ts";
import type { PluginTool } from "./types.ts";
import { demoServer } from "./notes.ts";

export async function connect(draft: Draft | undefined, values: Record<string, string>, secrets: string[], signal: AbortSignal, revoke: () => void) {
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
    const tools = convertTools(result.tools, secrets, view?.allowedTools);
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
      const transport = new StdioClientTransport({ command: view.command, args: view.args, cwd: view.cwd, env: values, stderr: "ignore" });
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
      const result = await client.callTool({ name: tool.original, arguments: input }, undefined, options());
      if (result.isError || !Array.isArray(result.content) || result.content.length > 20 || !current()) throw new Error("Invalid result.");
      return result.content.map(item => {
        if (item.type !== "text" || typeof item.text !== "string" || item.text.length > 2000 || /[\p{Cf}\p{Cs}\x00-\x08\x0b-\x1f\x7f-\x9f]/u.test(item.text) ||
            secrets.some(secret => item.text.includes(secret)) || maskCredentialPatterns(item.text) !== item.text) throw new Error("Unsafe text.");
        return item.text as string;
      });
    } };
  } catch (error) { await close(); throw error; }
}

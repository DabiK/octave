import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import { normalizeContext } from "@earendil-works/pi-ai";
import { createModelAuth } from "../../src/model-auth.ts";
import { createModelAccess, type ModelAccess } from "../../src/models.ts";

/** Tarifs API publics du 28 décembre 2026, en dollars par million de jetons : entrée, cache lu, cache écrit, sortie. */
export const PRICES: Record<string, readonly [number, number, number, number]> = {
  "gpt-6.2-sol": [2, 0.1, 2.5, 10],
  "gpt-6.3-astra": [8, 0.4, 10, 40],
};
/** Dollars au tarif API par point de quota hebdomadaire, tirés des compteurs Codex locaux de décembre 2026. Sol : moyenne de 20 points, peu
 * dispersés. Astra : premier quartile de 52 points très dispersés (moyenne 6,07), pour s'arrêter trop tôt plutôt que trop tard. */
export const USD_PER_POINT: Record<string, number> = { "gpt-6.2-sol": 4.7, "gpt-6.3-astra": 1.93 };
/** Un appel sans compteurs (coupé, en erreur après son départ) compte pour ce montant : son vrai coût est inconnu. */
export const UNMETERED_USD: Record<string, number> = { "gpt-6.2-sol": 0.1, "gpt-6.3-astra": 0.4 };
/** Champs refusés par la connexion ChatGPT (voir `buildParams` de Pi). Retirés à l'identique pour les trois outils. */
export const UNSUPPORTED_FIELDS = ["max_output_tokens", "prompt_cache_options", "prompt_cache_retention", "service_tier", "temperature"] as const;

export interface Usage { input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number }
export interface Run { id: string; model: string; effort: string }
export interface CallRow {
  run: string; at: string; ms: number; status: number; kind: "call" | "refused";
  effort?: string | null; effortMismatch?: true; stripped?: string[]; reason?: string; usage?: Usage; usd?: number; points?: number; quota?: Record<string, string>; end?: string;
}
export type Send = (payload: Record<string, unknown>, signal: AbortSignal) => Promise<Response>;

export function costOf(model: string, usage: Usage): number {
  const price = PRICES[model];
  if (!price) throw new Error("Unknown price");
  // Au-delà de 272 000 jetons d'entrée, OpenAI double l'entrée et majore la sortie de moitié.
  const long = usage.input > 272_000;
  const [input, read, write, output] = price;
  const fresh = Math.max(0, usage.input - usage.cacheRead - usage.cacheWrite);
  return ((fresh * input + usage.cacheRead * read + usage.cacheWrite * write) * (long ? 2 : 1) + usage.output * output * (long ? 1.5 : 1)) / 1e6;
}

const count = (value: unknown): number => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
function readUsage(raw: any): Usage | undefined {
  if (!raw || !Number.isSafeInteger(raw.input_tokens) || !Number.isSafeInteger(raw.output_tokens)) return;
  return { input: raw.input_tokens, output: raw.output_tokens, cacheRead: count(raw.input_tokens_details?.cached_tokens),
    cacheWrite: count(raw.input_tokens_details?.cache_write_tokens), reasoning: count(raw.output_tokens_details?.reasoning_tokens) };
}

/** Lit la fin d'un flux SSE sans garder son contenu : seuls l'état final et les compteurs en sortent. */
export class UsageScanner {
  private line = "";
  private readonly decoder = new TextDecoder();
  usage: Usage | undefined;
  end: string | undefined;
  push(chunk: Uint8Array): void {
    this.line += this.decoder.decode(chunk, { stream: true });
    for (let cut = this.line.indexOf("\n"); cut >= 0; cut = this.line.indexOf("\n")) {
      this.read(this.line.slice(0, cut));
      this.line = this.line.slice(cut + 1);
    }
  }
  finish(): void { this.read(this.line); this.line = ""; }
  private read(line: string): void {
    if (!line.startsWith("data:") || !/"response\.(?:completed|incomplete|failed)"|"type":\s*"error"/.test(line.slice(0, 400))) return;
    try {
      const event = JSON.parse(line.slice(5));
      if (!/^(?:response\.(?:completed|incomplete|failed)|error)$/.test(event.type)) return;
      this.end = event.type === "error" ? `error:${String(event.code ?? event.error?.code ?? "").slice(0, 60)}`
        : event.type === "response.failed" ? `failed:${String(event.response?.error?.code ?? "").slice(0, 60)}` : event.type.slice(9);
      this.usage = readUsage(event.response?.usage) ?? this.usage;
    } catch { /* Ligne incomplète : l'essai restera sans compteurs et sera signalé. */ }
  }
}

const hosted = /^(?:web_search|web_search_preview|file_search|code_interpreter|computer|computer_use_preview|image_generation|mcp)/;
/** Outils proposés au modèle : dans `tools`, ou dans un élément `additional_tools` de l'entrée pour les modèles récents. */
export function offeredTools(payload: Record<string, unknown>): { type?: unknown; name?: unknown }[] {
  const items = Array.isArray(payload.input) ? payload.input.filter(item => item?.type === "additional_tools").flatMap(item => Array.isArray(item.tools) ? item.tools : []) : [];
  return [...(Array.isArray(payload.tools) ? payload.tools : []), ...items];
}
function hostedTool(payload: Record<string, unknown>): string | undefined {
  // Codex range ses outils dans des espaces de noms : la liste s'allonge pendant le parcours.
  const tools: { type?: unknown; tools?: unknown }[] = offeredTools(payload);
  for (const tool of tools) {
    if (hosted.test(String(tool?.type))) return String(tool.type).slice(0, 40);
    if (Array.isArray(tool?.tools)) tools.push(...tool.tools);
  }
  return undefined;
}

/** Effort réellement demandé : un élément `configuration_update` l'emporte sur `reasoning.effort`. */
function requestedEffort(payload: Record<string, unknown>): string | null {
  let effort = (payload.reasoning as { effort?: unknown } | undefined)?.effort;
  if (Array.isArray(payload.input)) for (const item of payload.input) {
    if (item?.type === "configuration_update") effort = item.reasoning?.effort ?? item.configuration?.reasoning?.effort ?? "configuration_update";
  }
  return typeof effort === "string" ? effort.slice(0, 20) : null;
}

export interface Relay {
  readonly port: number;
  readonly rows: readonly CallRow[];
  /** Rend le chemin à donner à l'outil : il désigne l'essai et ne contient aucun secret. */
  open(run: Run): string;
  close(id: string): void;
  spentPoints(): number;
  halted(): string | undefined;
  stop(): Promise<void>;
}

/**
 * Relais local des trois outils. La connexion ChatGPT reste ici : les conteneurs n'ont qu'une adresse propre à chaque essai.
 * Il impose le modèle, refuse les outils hébergés, compte les jetons et s'arrête au plafond. Aucun contenu n'est journalisé.
 */
export async function startRelay(options: {
  send: Send; capPoints: number; spentPoints?: number; onRow?(row: CallRow): void; port?: number;
}): Promise<Relay> {
  const runs = new Map<string, Run>(), rows: CallRow[] = [];
  // Un appel n'est compté qu'à sa fin. Chacun réserve donc, tant qu'il court, le plus cher vu jusque-là : le dépassement se limite à un appel hors norme.
  let points = options.spentPoints ?? 0, reserved = 0, dearest = 0, halt: string | undefined;
  let quotaStart: number | undefined;
  const add = (row: CallRow) => { rows.push(row); options.onRow?.(row); };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const [, id, rest] = /^\/r\/([a-z0-9-]+)\/v1(\/[^?]*)(?:\?.*)?$/.exec(req.url ?? "") ?? [];
    const run = id ? runs.get(id) : undefined;
    const refuse = (status: number, reason: string) => {
      if (run) add({ run: run.id, at: new Date(started).toISOString(), ms: 0, status, kind: "refused", reason });
      req.resume();
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: reason, type: "bench_relay", code: reason } }));
    };
    if (!run) { refuse(404, "unknown_run"); return; }
    if (req.method === "GET" && rest === "/models") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: run.model, object: "model" }] }));
      return;
    }
    if (req.method !== "POST" || rest !== "/responses") { refuse(404, `route:${String(rest).slice(0, 60)}`); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      if ((size += chunk.length) > 64_000_000) { refuse(413, "too_large"); return; }
      chunks.push(chunk);
    }
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(Buffer.concat(chunks).toString()); } catch { refuse(400, "invalid_json"); return; }
    if (payload.model !== run.model) { refuse(403, `model:${String(payload.model).slice(0, 60)}`); return; }
    const forbidden = hostedTool(payload);
    if (forbidden) { refuse(403, `hosted_tool:${forbidden}`); return; }
    if (payload.stream !== true) { refuse(400, "stream_required"); return; }
    const hold = Math.max(dearest, UNMETERED_USD[run.model]! / USD_PER_POINT[run.model]!);
    if (!halt && points + reserved + hold > options.capPoints) halt = "cap";
    if (halt) { refuse(429, "bench_quota_cap"); return; }
    const effort = requestedEffort(payload), stripped = UNSUPPORTED_FIELDS.filter(field => field in payload);
    for (const field of stripped) delete payload[field];
    reserved += hold;
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    let status = 0, quota: Record<string, string> | undefined;
    const scan = new UsageScanner();
    try {
      const upstream = await options.send(payload, abort.signal);
      status = upstream.status;
      for (const [name, value] of upstream.headers) if (/^x-[a-z0-9-]+-(?:primary|secondary)-(?:used-percent|window-minutes|reset-at)$/.test(name)) (quota ??= {})[name] = value.slice(0, 40);
      const headers: Record<string, string> = { "content-type": upstream.headers.get("content-type") ?? "text/event-stream" };
      const wait = upstream.headers.get("retry-after");
      if (wait) headers["retry-after"] = wait;
      res.writeHead(status, headers);
      if (upstream.body) for await (const chunk of upstream.body) {
        scan.push(chunk);
        // L'abandon doit rompre l'attente : si l'outil est déjà parti, « drain » ne viendra plus.
        if (!res.write(chunk)) await once(res, "drain", { signal: abort.signal });
      }
      scan.finish();
      res.end();
    } catch {
      scan.end ??= abort.signal.aborted ? "client_closed" : "relay_failure";
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" }).end('{"error":{"message":"Relay failure","type":"bench_relay"}}');
      else res.destroy();
    } finally {
      reserved -= hold;
    }
    const usd = scan.usage ? costOf(run.model, scan.usage) : status >= 400 ? 0 : UNMETERED_USD[run.model]!;
    const spent = usd / USD_PER_POINT[run.model]!;
    points += spent;
    dearest = Math.max(dearest, spent);
    const used = Number(quota?.["x-codex-primary-used-percent"] ?? NaN);
    if (Number.isFinite(used)) {
      quotaStart ??= used;
      // Le compteur du fournisseur prime s'il avance plus vite que l'estimation. Un autre usage de l'abonnement y compte aussi.
      if (used - quotaStart + (options.spentPoints ?? 0) >= options.capPoints || used >= 97) halt ??= "provider quota";
    }
    add({ run: run.id, at: new Date(started).toISOString(), ms: Date.now() - started, status, kind: "call", effort, usd, points: spent,
      ...(effort === run.effort ? {} : { effortMismatch: true as const }), ...(stripped.length ? { stripped } : {}), ...(scan.usage ? { usage: scan.usage } : {}), ...(quota ? { quota } : {}), ...(scan.end ? { end: scan.end } : {}) });
  }

  const server: Server = createServer((req, res) => { handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); });
  server.requestTimeout = 0;
  // Pas de WebSocket : les trois outils doivent passer par le même transport.
  server.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n"));
  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Relay port unavailable");
  return {
    port: address.port, rows,
    open(run) { if (!PRICES[run.model]) throw new Error(`No price for ${run.model}`); runs.set(run.id, run); return `/r/${run.id}/v1`; },
    close(id) { runs.delete(id); },
    spentPoints: () => points,
    halted: () => halt,
    async stop() { server.closeAllConnections(); server.close(); await once(server, "close"); },
  };
}

/** Envoi par la connexion ChatGPT d'Octave. */
export async function subscriptionSend(): Promise<Send> {
  const auth = await createModelAuth(undefined, undefined, { oauthOnly: true });
  if (!(await auth.credentials.list()).some(item => item.providerId === "openai" && item.type === "oauth")) throw new Error("Octave has no ChatGPT login. Run npm run chat, then /login openai.");
  const access = createModelAccess({}, auth);
  await access.initialize(AbortSignal.timeout(15_000));
  return sendThrough(access);
}

/** Pi porte l'authentification ; la requête de l'outil part telle quelle, en un seul essai. */
export function sendThrough(access: Pick<ModelAccess, "resolve" | "stream">, transport: typeof fetch = fetch): Send {
  return (payload, signal) => new Promise<Response>((resolve, reject) => {
    const model = access.resolve(`openai/${String(payload.model)}`);
    const session = typeof payload.prompt_cache_key === "string" ? payload.prompt_cache_key : undefined;
    let sent = false;
    void (async () => {
      const stream = await access.stream(model, normalizeContext({ messages: [] }), {
        maxRetries: 0, signal, transport: "sse", ...(session ? { sessionId: session } : {}), onPayload: () => payload,
        fetch: async (url, init) => {
          if (sent) throw new Error("Internal retry refused");
          sent = true;
          const response = await transport(url, { ...init, redirect: "error" });
          // Pi lit une copie pour finir son appel ; l'outil reçoit le flux d'origine.
          const copy = response.clone();
          resolve(response);
          return copy;
        },
      });
      await stream.result();
      // Sans effet après une réponse. Sinon, Pi a rangé la panne dans son résultat : l'outil doit la recevoir au lieu d'attendre.
      reject(new Error("No response from the provider"));
    })().catch(reject);
  });
}

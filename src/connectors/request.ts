// Une demande coupée était-elle partie ? L'erreur ne le dit pas : une liaison coupée pendant le chiffrement, avant tout envoi, et une
// autre coupée après rendent le même ECONNRESET. Node l'annonce au moment où il écrit la demande.
import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";

/** Rien n'est parti : recommencer ne double rien. `code` : la panne, sans l'adresse appelée. */
export class Unsent extends Error {
  readonly code: string;
  constructor(code: string) { super(`The request was not sent (${code}).`); this.code = code; }
}

/** `seen` : Node a annoncé cette demande. Sans cela, son silence sur l'envoi ne prouverait rien. */
interface Attempt { seen: boolean; sent: boolean }
const attempts = new AsyncLocalStorage<Attempt>(), requests = new WeakMap<object, Attempt>();
const on = (name: string, note: (request: object) => void) => channel(name).subscribe(message => note((message as { request: object }).request));
on("undici:request:create", request => { const attempt = attempts.getStore(); if (attempt) { attempt.seen = true; requests.set(request, attempt); } });
on("undici:client:sendHeaders", request => { const attempt = requests.get(request); if (attempt) attempt.sent = true; });

/** Code d'une panne de réseau, s'il en a un. Court et sans rien de la demande : il peut s'écrire dans un journal. */
export function failureCode(error: unknown): string | undefined {
  if (error instanceof Unsent) return error.code;
  const code = ((error as { cause?: unknown } | undefined)?.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? code : undefined;
}

/** `fetch`, qui lève `Unsent` quand la demande n'a pas quitté la machine, même coupée par un délai ou un arrêt. */
export const trackedFetch: typeof fetch = async (input, init) => {
  if (init?.signal?.aborted) throw new Unsent("ABORTED");
  const attempt: Attempt = { seen: false, sent: false };
  try { return await attempts.run(attempt, () => fetch(input, init)); }
  catch (error) {
    if (!attempt.seen || attempt.sent) throw error;
    throw new Unsent(failureCode(error) ?? ({ TimeoutError: "TIMEOUT", AbortError: "ABORTED" } as Record<string, string>)[(error as Error).name] ?? "NOT_SENT");
  }
};

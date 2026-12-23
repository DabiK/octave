/** Le navigateur ne retient que le droit de réouverture du moteur demandé.
 * Chaque page reçoit du lanceur ses propres identifiants en mémoire. */
export interface Access { url: string; token: string; launcher?: string; /** Moteur d'attente : aucun projet n'est encore choisi. */ waiting?: true }
interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void }
type Exchange = (body: { engine: string; key?: string; reopen?: string }) => Promise<unknown>;
const valid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export async function pageAccess(engine: string, key: string | undefined, storage: Storage | undefined, exchange: Exchange): Promise<Access | undefined> {
  const name = "octave:reouverture:" + engine;
  let reopen: string | undefined;
  if (!key) {
    try { reopen = storage?.getItem(name) ?? undefined; } catch { return; }
    if (!valid(reopen)) return;
  }
  try {
    const reply = await exchange(key ? { engine, key } : { engine, reopen }) as Partial<Access> & { reopen?: string } | null;
    if (typeof reply?.url !== "string" || !valid(reply.token)) return;
    if (valid(reply.reopen) && reply.reopen !== reopen) {
      try { storage?.setItem(name, reply.reopen); } catch { /* Accès limité à la page ouverte. */ }
    }
    return { url: reply.url, token: reply.token, ...(valid(reply.launcher) ? { launcher: reply.launcher } : {}), ...(reply.waiting === true ? { waiting: true } : {}) };
  } catch { return; }
}

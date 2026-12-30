// Une messagerie en mémoire, qui n'est aucune vraie : son préfixe, ses tailles et ses pannes diffèrent exprès de Telegram.
import { setTimeout as pause } from "node:timers/promises";
import { ConnectorError, splitText } from "../../src/connectors/contract.ts";
import type { Address, Connector, Incoming, Outgoing, Person } from "../../src/connectors/contract.ts";

export const CAMILLE: Person = { id: "7001", name: "Camille", handle: "@camille" }, AUTRE: Person = { id: "7002", name: "Camille", handle: "@camille" };
export const CLE = "cle-secrete-de-la-messagerie";

export interface Sent extends Outgoing { to: Address }
export function messagerie({ type = "essai", max = 4000 }: { type?: string; max?: number } = {}) {
  const waiting: { cursor: number; arrival: Incoming }[] = [], sent: Sent[] = [], settled: string[] = [], published: string[] = [], calls = { listen: 0 }, /** Signes « je réfléchis » reçus, puis de quoi en retenir un en route. */ waits: { to: Address; bubble: number; step: number; signal: AbortSignal }[] = [], slow: { typing?: Promise<void>; refusal?: ConnectorError } = {}, /** Comptes écoutés en ce moment. */ listening: string[] = [], /** Temps que met une écoute à se fermer. */ closing = { ms: 0 };
  /** Pannes à venir, dans l'ordre. `after` : l'envoi est arrivé, puis la réponse s'est perdue. */
  const failures: { listen: ConnectorError[]; send: { error: ConnectorError; after?: true }[] } = { listen: [], send: [] };
  let cursor = 0, message = 0;
  const connector: Connector = {
    type, label: "Essai", prefix: "!", style: "Essai lit du texte.",
    setup: { steps: ["Demandez une clé."], fields: [{ name: "key", label: "Clé", help: "Une clé d'essai.", secret: true }] },
    async check({ credentials }) {
      if (!credentials.key?.startsWith(CLE)) throw new ConnectorError("credentials", "Essai refused this key.");
      return { id: credentials.key, name: "Nova", handle: "@nova" };
    },
    async listen(line) {
      calls.listen++;
      listening.push(line.account.id);
      try {
        let from = Number(line.cursor ?? 0);
        for (; !line.signal.aborted; await pause(2)) {
          const failure = failures.listen.shift();
          if (failure) throw failure;
          line.online();
          const batch = waiting.filter(item => item.cursor > from);
          if (!batch.length) continue;
          line.receive(batch.map(item => item.arrival), String(batch.at(-1)!.cursor));
          from = batch.at(-1)!.cursor;
        }
      } finally { if (closing.ms) await pause(closing.ms); listening.splice(listening.indexOf(line.account.id), 1); }
    },
    async send(_line, to, outgoing) {
      const failure = failures.send.shift();
      if (failure && !failure.after) throw failure.error;
      sent.push({ ...outgoing, to });
      if (failure) throw failure.error;
    },
    split: text => splitText(text, max),
    async settle(_line, arrival) { settled.push(arrival); },
    async typing({ signal }, to, waiting) {
      waits.push({ to, signal, ...waiting });
      if (slow.refusal) throw slow.refusal;
      if (slow.typing) await Promise.race([slow.typing, new Promise<void>((_done, fail) => signal.addEventListener("abort", () => fail(new Error("Arrêté."))))]);
    },
    async publish(_line, commands) { published.push(...commands.map(({ name }) => name)); },
  };
  const arrive = (arrival: Incoming) => { waiting.push({ cursor: ++cursor, arrival }); };
  return { connector, sent, settled, published, calls, waits, slow, failures, waiting, listening, closing,
    texts: () => sent.map(item => item.text),
    /** Écrit au bot, dans sa conversation privée sauf mention contraire. */
    write(text: string, { from = CAMILLE, ...more }: { from?: Person } & Partial<Extract<Incoming, { type: "message" }>> = {}) {
      arrive({ type: "message", id: `m${++message}`, at: new Date().toISOString(), sender: from, address: { conversation: `c-${from.id}` }, direct: true, text, attachments: [], ...more });
    },
    /** Choisit une réponse du dernier message qui la propose. */
    press(label: string, from = CAMILLE, address?: Address) {
      const choice = sent.findLast(item => item.choices?.some(entry => entry.label === label))?.choices?.find(entry => entry.label === label);
      if (!choice) throw new Error(`Aucun choix « ${label} »`);
      arrive({ type: "choice", id: `p${++message}`, at: new Date().toISOString(), sender: from, choice: choice.id, ...(address ? { address } : {}) });
      return choice.id;
    },
    pressId(choice: string, from = CAMILLE) { arrive({ type: "choice", id: `p${++message}`, at: new Date().toISOString(), sender: from, choice }); } };
}

import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import lockfile from "proper-lockfile";
import { AgentRunError } from "./agent-run.ts";
import { SESSION_ID_PATTERN, ownStart, sameProcess, sourceFolder } from "./session-log.ts";
import { privateEntry, publishPrivate } from "./private-entry.ts";
import type { InboxEvent } from "./event-inbox.ts";
import type { ResumeBase, ResumeSettings } from "./session-resume.ts";
import type { TaskResult } from "./task-result.ts";

interface Operation {
  agent: string; call: string; codeHash: string;
  state: "unknown" | "completed" | "error";
  cell?: string;
}
export type RequestSource = "btw" | "event";
export interface Receipt {
  key: string; prompt: string; acceptedAt: string; settings: ResumeSettings; turn: number;
  turnId?: string;
  bundleId?: string;
  /** Origine d'une demande venue de l'hôte et non de la personne. */
  source?: RequestSource;
  operations: Operation[];
  /** Événements remis à ce tour en plus de sa demande : un tour coupé garde leur trace. */
  events?: Pick<InboxEvent, "source" | "at" | "text">[];
  result?: { ok: true; text: string; task?: TaskResult } | { ok: false; reason: string };
  /** Tour d'un événement échoué avant toute réponse du modèle : rien n'a eu lieu, un autre essai est permis sous un autre reçu. */
  unanswered?: true;
  generation?: string;
  prepared?: true;
  origin?: { sessionId: string; version: string; textOnly?: true };
  previous?: string;
}

function read(path: string) {
  privateEntry(path, false);
  return JSON.parse(readFileSync(path, "utf8"));
}

export function syncDirectory(directory: string) {
  // Windows does not support directory fsync. The corresponding moves use WRITE_THROUGH.
  if (process.platform === "win32") return;
  const fd = openSync(directory, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** Remplace un fichier privé en une fois : un lecteur voit l'ancien contenu ou le nouveau, jamais un mélange. */
export function publish(path: string, value: unknown) {
  const temp = join(dirname(path), randomUUID() + ".tmp");
  try {
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx", flush: true });
    publishPrivate(temp, path, true);
    syncDirectory(dirname(path));
  } finally { rmSync(temp, { force: true }); }
}

/** Dossier de la première session de la lignée : il porte ce que toutes ses reprises partagent. */
export function lineageRoot(directory: string): string {
  privateEntry(dirname(directory), true);
  const root = dirname(directory), seen = new Set<string>();
  let id = basename(directory), cwd: unknown;
  for (;;) {
    if (!SESSION_ID_PATTERN.test(id) || seen.has(id)) throw new AgentRunError("Invalid session lineage.");
    seen.add(id);
    const dir = join(root, id);
    privateEntry(dir, true);
    const identity = read(join(dir, "session.json"));
    cwd ??= identity.cwd;
    if (identity.sessionId !== id || identity.cwd !== cwd) throw new AgentRunError("Inconsistent session lineage.");
    if (!identity.resumedFrom) return dir;
    id = identity.resumedFrom;
    cwd = sourceFolder(identity);
  }
}
const registry = (directory: string) => join(lineageRoot(directory), "requests");
/** Reçu d'une demande lu dans le dossier de sa lignée, sans en être propriétaire. */
export function requestReceipt(root: string, id: string): Receipt | undefined {
  const path = join(root, "requests"), key = digest(id);
  return privateEntry(path, true, true) && privateEntry(join(path, key + ".json"), false, true) ? receipt(path, key) : undefined;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
function receipt(path: string, key: string): Receipt {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new AgentRunError("Invalid receipt ID.");
  const row = read(join(path, key + ".json"));
  if (row?.key !== key || typeof row.prompt !== "string" || !Array.isArray(row.operations)
    || !Number.isSafeInteger(row.turn) || row.turn < 1 || !Number.isFinite(Date.parse(row.acceptedAt))) {
    throw new AgentRunError("Unreadable request receipt.");
  }
  return row;
}

/** Le curseur est local à chaque session. Les reçus sont partagés par toute la lignée. */
export function latestReceipt(directory: string): Receipt | undefined {
  const head = join(directory, "request.json");
  if (!privateEntry(head, false, true)) return;
  const { key, priorLocal } = read(head);
  if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) throw new AgentRunError("Invalid receipt ID.");
  const path = registry(directory);
  privateEntry(path, true);
  let row = receipt(path, key);
  // Un arrêt entre la publication du curseur et la confirmation du reçu laisse le tour précédent actif.
  if (row.prepared || row.settings?.sessionId !== basename(directory)) {
    if (!priorLocal) return;
    row = receipt(path, priorLocal);
    if (row.prepared || row.settings?.sessionId !== basename(directory)) throw new AgentRunError("Receipt belongs to another session.");
  }
  return row;
}

/** Demandes antérieures interrompues avant le premier point de reprise de leur session. */
export function priorRequests(directory: string, row: Receipt, through?: string) {
  const prior: Receipt[] = [], seen = new Set([row.key]);
  if (!row.previous || row.key === through) return prior;
  const path = registry(directory);
  privateEntry(path, true);
  while (row.previous) {
    if (seen.has(row.previous)) throw new AgentRunError("Invalid request chain.");
    seen.add(row.previous);
    row = receipt(path, row.previous);
    prior.push(row);
    if (row.key === through) break;
  }
  return prior.reverse();
}

/** Un seul moteur écrit les reçus privés d'une lignée. Aucun code ni résultat brut dans events.jsonl. */
export class ExecutionStore {
  private path: string;
  private directory: string;
  private readonly token = randomUUID();
  /** Dossier partagé de la lignée. */
  get root() { return dirname(this.path); }
  get lineageId() { return basename(this.root); }
  private get owner() { return join(this.path, "owner.json"); }
  private constructor(directory: string) {
    this.directory = directory;
    this.path = registry(directory);
    mkdirSync(this.path, { mode: 0o700, recursive: true });
    privateEntry(this.path, true);
    syncDirectory(dirname(this.path));
    syncDirectory(dirname(directory));
  }

  static async open(directory: string) {
    const store = new ExecutionStore(directory);
    // Avant le verrou : chaque `ps` bloque la boucle, qui doit le rafraîchir.
    const { processStarted: start, processStartedUtc } = ownStart();
    try {
      // La fraîcheur du verrou protège seulement cette courte section. Un gros snapshot peut
      // bloquer la boucle de Node sans que le moteur vivant perde la propriété de la lignée.
      const release = await lockfile.lock(store.path, { stale: 3000, update: 1000,
        retries: { retries: 17, minTimeout: 250, maxTimeout: 250, factor: 1 } });
      try {
        if (privateEntry(store.owner, false, true)) {
          const owner = read(store.owner);
          if (!Number.isSafeInteger(owner.pid) || owner.pid < 1) throw new Error();
          if (sameProcess(owner.pid, owner.start, owner.processStartedUtc) !== false) throw new Error();
        }
        publish(store.owner, { pid: process.pid, start, processStartedUtc, token: store.token });
      } finally { await release(); }
    } catch { throw new AgentRunError("Session lineage already in use or resume registry inaccessible."); }
    return store;
  }

  async close() {
    if (privateEntry(this.owner, false, true) && read(this.owner).token === this.token) rmSync(this.owner);
  }

  admit(id: string, prompt: string, settings: ResumeSettings, turn: number, base?: ResumeBase, lookupOnly = false, source?: RequestSource, bundleId?: string) {
    // Les anciens clients utilisaient un compteur local. Seuls les UUID sont stables entre deux sessions.
    const key = digest(SESSION_ID_PATTERN.test(id) ? id : settings.sessionId + "/" + id);
    const path = join(this.path, key + ".json");
    if (privateEntry(path, false, true)) {
      const row = receipt(this.path, key);
      // Préparé mais jamais ouvert, un événement a pu absorber d'autres occurrences manquées depuis.
      const renewed = row.prepared && row.source === "event";
      if (row.bundleId !== bundleId || !bundleId && row.prompt !== prompt && !renewed || row.source !== source) throw new AgentRunError("This ID is already associated with another request.");
      if (!row.prepared) return { duplicate: true, row };
    }
    if (lookupOnly) return;
    const priorLocal = latestReceipt(this.directory)?.key;
    const previous = priorLocal ?? base?.pending?.key ?? base?.transcript.requestKey;
    const row: Receipt = { key, prompt, ...(bundleId ? { bundleId } : {}), ...(source ? { source } : {}), acceptedAt: new Date().toISOString(), settings, turn, operations: [], previous };
    if (base) {
      const version = basename(base.versionDirectory);
      if (version !== "0") row.origin = { sessionId: basename(dirname(dirname(base.versionDirectory))), version, ...(!base.snapshot ? { textOnly: true } : {}) };
    }
    this.save({ ...row, prepared: true });
    publish(join(this.directory, "request.json"), { key, priorLocal });
    try { this.save(row); }
    catch (error) {
      // Un fsync peut échouer après le renommage. Aucun outil n’a démarré à ce stade.
      try { this.save({ ...row, prepared: true }); }
      catch { throw new AgentRunError("Could not confirm that the request was recorded on disk. Check the registry before retrying."); }
      throw error;
    }
    return { duplicate: false, row };
  }

  /** Vrai si cette demande de la lignée a déjà été admise, quel qu'en soit le résultat. */
  admitted(id: string): boolean {
    const key = digest(id);
    return privateEntry(join(this.path, key + ".json"), false, true) && !receipt(this.path, key).prepared;
  }

  /** Vrai si le registre prouve que cette demande a échoué avant toute réponse du modèle. Un tour coupé n'a pas cette preuve. */
  unanswered(id: string): boolean {
    const key = digest(id);
    return privateEntry(join(this.path, key + ".json"), false, true) && receipt(this.path, key).unanswered === true;
  }

  /** Refuse toute écriture dans la lignée dès qu'un autre moteur en est propriétaire. */
  guard() {
    privateEntry(this.path, true);
    if (read(this.owner).token !== this.token) throw new AgentRunError("Resume lock lost.");
  }

  save(row: Receipt) {
    this.guard();
    publish(join(this.path, row.key + ".json"), row);
  }

  begin(row: Receipt, agent: string, call: string, code: string) {
    const operation: Operation = { agent, call, codeHash: digest(code), state: "unknown" };
    row.operations.push(operation);
    this.save(row);
    return (cell: string, failed: boolean) => {
      operation.cell = cell;
      operation.state = failed ? "error" : "completed";
      this.save(row);
    };
  }
}

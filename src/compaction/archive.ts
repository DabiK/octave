import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addSecretVariants, maskSecrets } from "../secrets.ts";

export interface SourceRef { id: string; digest: string }
export interface ArchiveRecord extends SourceRef {
  schemaVersion: 1; kind: string; bytes: number; losses: string[]; payload: unknown;
}
export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const privateKey = /^(headers?|authorization|auth|credentials?|api[_-]?key|password|token|env|environment|signature|access[_-]?token|refresh[_-]?token|id[_-]?token|private[_-]?key|secret|thinking|thinkingSignature|textSignature)$/i;
const redacted = "[credential removed]";

/** Deliberately expurgated boundary. No environment object or auth header is captured. */
export function expurgate(value: unknown, secrets: readonly string[], losses: string[]): unknown {
  return expurgateValue(value, secrets.filter(secret => secret.length >= 4), losses);
}
function expurgateValue(value: unknown, secrets: readonly string[], losses: string[]): unknown {
  if (typeof value === "string") {
    const clean = maskSecrets(value, secrets, redacted)
      .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+\/-]+=*)/gi, redacted)
      .replace(/((?:api[_-]?key|password|authorization|access[_-]?token)["']?\s*[=:]\s*["']?)(?!\[credential removed\])[^\s"',;}]+/gi, "$1" + redacted);
    if (clean !== value) losses.push("credential text expurgated");
    return clean;
  }
  if (Array.isArray(value)) return value.filter(item => {
    if (item && typeof item === "object" && ["thinking", "redacted_thinking"].includes(item.type)) {
      losses.push("private thinking omitted"); return false;
    }
    return true;
  }).map(item => expurgateValue(item, secrets, losses));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    if (privateKey.test(key)) { losses.push(`field ${key} omitted`); return []; }
    const clean = maskSecrets(key, secrets, redacted);
    if (clean !== key) losses.push("credential text expurgated");
    return [[clean, expurgateValue(item, secrets, losses)]];
  }));
  return value;
}

export class ArchiveReader {
  readonly directory: string;
  readonly sessionId: string;
  private readonly checkPrivate?: (path: string, directory: boolean) => void;

  constructor(directory: string, sessionId: string, checkPrivate?: (path: string, directory: boolean) => void) {
    this.directory = directory;
    this.sessionId = sessionId;
    this.checkPrivate = checkPrivate;
  }

  read(ref: SourceRef): ArchiveRecord {
    if (!ref || typeof ref.id !== "string" || !ref.id.startsWith(`${this.sessionId}:`)) throw new Error("Unknown source.");
    const sequence = ref.id.slice(this.sessionId.length + 1);
    if (!/^[1-9]\d*$/.test(sequence)) throw new Error("Unknown source.");
    const records = join(this.directory, "records");
    const path = join(records, `${sequence}.json`);
    this.checkPrivate?.(this.directory, true);
    this.checkPrivate?.(records, true);
    this.checkPrivate?.(path, false);
    if (!existsSync(path)) throw new Error("Source not found.");
    const record = JSON.parse(readFileSync(path, "utf8")) as ArchiveRecord;
    if (record.id !== ref.id || record.digest !== ref.digest || digest(record.payload) !== ref.digest) throw new Error("Source digest mismatch.");
    return record;
  }
}

/** Synchronous, sole host writer. Immutable files fsynced before pointer rename.
 * Avec un dossier, seules les références restent en mémoire ; sans dossier, la mémoire est l'unique copie. */
export class Archive extends ArchiveReader {
  private sequence = 0;
  private readonly refs: SourceRef[] = [];
  private readonly records: ArchiveRecord[] = [];
  private secrets: string[] = [];
  constructor(directory = "", secrets: readonly string[] = []) {
    super(directory, randomUUID());
    this.addSecrets(secrets);
    if (!directory) return;
    // Never silently attach a second writer to an existing session directory.
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const lock = openSync(join(directory, "owner.json"), "wx", 0o600);
    try { writeFileSync(lock, JSON.stringify({ schemaVersion: 1, sessionId: this.sessionId })); fsyncSync(lock); }
    finally { closeSync(lock); }
    mkdirSync(join(directory, "records"), { mode: 0o700 });
  }
  addSecrets(values: Iterable<string>): void { this.secrets = addSecretVariants(this.secrets, values); }

  clean(value: unknown): { payload: unknown; losses: string[] } {
    const losses: string[] = [];
    const payload = expurgateValue(value, this.secrets, losses);
    return { payload: JSON.parse(JSON.stringify(payload)), losses: [...new Set(losses)] };
  }
  override read(ref: SourceRef): ArchiveRecord {
    if (this.directory) return super.read(ref);
    const record = this.records.find(row => row.id === ref.id && row.digest === ref.digest);
    if (!record) throw new Error("Source not found.");
    return record;
  }
  immutable(path: string, value: unknown): void {
    if (!this.directory) return;
    const destination = join(this.directory, path);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); }
      finally { closeSync(fd); }
      // Exclusive link publishes only a complete file and cannot replace an immutable object.
      linkSync(temporary, destination);
    } finally { unlinkSync(temporary); }
  }

  publish(value: unknown): void {
    if (!this.directory) return;
    const temp = `active-${randomUUID()}.tmp`;
    this.immutable(temp, value);
    renameSync(join(this.directory, temp), join(this.directory, "active.json"));
  }
  append(kind: string, value: unknown): SourceRef {
    const { payload, losses } = this.clean(value);
    const id = `${this.sessionId}:${++this.sequence}`;
    const record: ArchiveRecord = { schemaVersion: 1, id, kind, digest: digest(payload), bytes: Buffer.byteLength(JSON.stringify(payload)), losses, payload };
    this.immutable(`records/${this.sequence}.json`, record);
    const ref = { id, digest: record.digest };
    if (this.directory) this.refs.push(ref);
    else this.records.push(record);
    return ref;
  }
  /** Relit et vérifie chaque fichier quand l'archive a un dossier : réservé aux bilans et aux tests. */
  list(): readonly ArchiveRecord[] { return this.directory ? this.refs.map(ref => this.read(ref)) : this.records; }
}

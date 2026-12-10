import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export type SharedPermission = "read" | "append" | "write";
export type SharedAccess = Record<string, SharedPermission>;
type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
type FailureKind = "permission" | "conflict" | "value";
type Row = { version: number; value?: Value };
type Transaction = { owner: string; versions: Map<string, number>; expires: number };
type Receipt = { owner: string; digest: string; result: object };

export const SHARED_LIMITS = { spaces: 64, selected: 16, bytes: 1_048_576, totalBytes: 8_388_608,
  depth: 40, openPerAgent: 16, receipts: 512, transactionMs: 300_000 } as const;
const levels: Record<SharedPermission, number> = { read: 1, append: 2, write: 3 };
const validName = (name: string) => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name);
class SharedFailure extends Error {
  readonly kind: FailureKind;
  readonly spaces: string[];
  constructor(kind: FailureKind, message: string, spaces: string[] = []) { super(message); this.kind = kind; this.spaces = spaces; }
}
const fail = (kind: FailureKind, message: string, spaces: string[] = []): never => { throw new SharedFailure(kind, message, spaces); };

function valueCopy(value: unknown, depth = 0): Value {
  if (depth > SHARED_LIMITS.depth) return fail("value", "Valeur shared trop imbriquée.");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => valueCopy(item, depth + 1));
  if (value && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, valueCopy(item, depth + 1)]));
  }
  return fail("value", "shared accepte uniquement des valeurs JSON finies.");
}
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

function appendOnly(before: Value | undefined, after: Value | undefined): boolean {
  if (Array.isArray(after)) return before === undefined || (Array.isArray(before) && after.length >= before.length
    && before.every((value, i) => isDeepStrictEqual(value, after[i])));
  if (after !== null && typeof after === "object" && !Array.isArray(after)) {
    return before === undefined || (before !== null && typeof before === "object" && !Array.isArray(before)
      && Object.entries(before).every(([key, value]) => Object.hasOwn(after, key) && isDeepStrictEqual(value, after[key])));
  }
  return false;
}

/** Session-owned data. All checks and writes below are synchronous, including multi-space commits. */
export class SharedSpaces {
  private readonly rows = new Map<string, Row>();
  private readonly access = new Map<string, SharedAccess>();
  private readonly transactions = new Map<string, Transaction>();
  private readonly receipts = new Map<string, Receipt>();
  private closed = false;
  private sequence = 0;
  private readonly observe?: (event: { type: string; [key: string]: unknown }) => void;
  constructor(observe?: (event: { type: string; [key: string]: unknown }) => void) { this.observe = observe; }

  grant(actor: string, requested: unknown, parent = "main"): SharedAccess {
    if (this.closed) return fail("permission", "Session shared fermée.");
    if (!requested || typeof requested !== "object" || Array.isArray(requested)) return fail("value", "access : dictionnaire espace → read|append|write requis.");
    const result: SharedAccess = {};
    for (const [name, permission] of Object.entries(requested)) {
      if (!validName(name) || typeof permission !== "string" || !["read", "append", "write"].includes(permission)) return fail("value", "Droit shared invalide.");
      const right = permission as SharedPermission;
      if (parent !== "main" && levels[this.permission(parent, name)] < levels[right]) return fail("permission", `Délégation de droit interdite : ${name}.`);
      result[name] = right;
    }
    this.access.set(actor, result);
    return { ...result };
  }

  permissions(actor: string): SharedAccess { return actor === "main" ? { "*": "write" } : { ...this.access.get(actor) }; }

  revoke(actor: string): void {
    this.access.delete(actor);
    for (const [id, tx] of this.transactions) if (tx.owner === actor) this.transactions.delete(id);
    for (const [id, receipt] of this.receipts) if (receipt.owner === actor) this.receipts.delete(id);
  }

  close(): void { this.closed = true; this.rows.clear(); this.access.clear(); this.transactions.clear(); this.receipts.clear(); }

  handle(actor: string, data: Record<string, unknown>, signal?: AbortSignal): object {
    try {
      signal?.throwIfAborted();
      if (this.closed || (actor !== "main" && !this.access.has(actor))) return fail("permission", "Agent shared inactif ou session fermée.");
      if (data.type === "shared.begin") return { ok: true, ...this.begin(actor, data.spaces) };
      if (data.type === "shared.commit") return this.commit(actor, data.transaction, data.values);
      if (data.type === "shared.abort") {
        const tx = this.transactions.get(String(data.transaction));
        if (tx && tx.owner !== actor) return fail("permission", "Ce bloc shared appartient à un autre agent.");
        if (tx) this.transactions.delete(String(data.transaction));
        return { ok: true };
      }
      return fail("value", "Opération shared inconnue.");
    } catch (error) {
      if (!(error instanceof SharedFailure)) throw error;
      return { ok: false, error: { kind: error.kind, message: error.message, spaces: error.spaces } };
    }
  }

  private permission(actor: string, name: string): SharedPermission {
    if (actor === "main") return "write";
    const access = this.access.get(actor);
    const permission = access && Object.hasOwn(access, name) ? access[name] : undefined;
    if (!permission) return fail("permission", `Espace shared non autorisé : ${name}.`, [name]);
    return permission;
  }

  private begin(actor: string, spaces: unknown): object {
    if (!Array.isArray(spaces) || !spaces.length || spaces.length > SHARED_LIMITS.selected
      || !spaces.every(name => typeof name === "string" && validName(name)) || new Set(spaces).size !== spaces.length) {
      return fail("value", "shared : sélectionner de 1 à 16 noms d'espaces distincts.");
    }
    for (const [id, tx] of this.transactions) if (tx.expires <= Date.now()) this.transactions.delete(id);
    if ([...this.transactions.values()].filter(tx => tx.owner === actor).length >= SHARED_LIMITS.openPerAgent) return fail("value", "Trop de blocs shared ouverts.");
    const versions = new Map<string, number>(), values: Record<string, Value> = {};
    for (const name of spaces as string[]) {
      this.permission(actor, name);
      const row = this.rows.get(name);
      versions.set(name, row?.version ?? 0);
      if (row?.value !== undefined) Object.defineProperty(values, name, { value: structuredClone(row.value), enumerable: true, writable: true, configurable: true });
    }
    if (size(values) > SHARED_LIMITS.bytes) return fail("value", "Instantané shared trop volumineux ; sélectionner moins d'espaces ou utiliser des références.");
    const transaction = randomUUID();
    this.transactions.set(transaction, { owner: actor, versions, expires: Date.now() + SHARED_LIMITS.transactionMs });
    return { transaction, values, versions: Object.fromEntries(versions) };
  }

  private commit(actor: string, id: unknown, proposed: unknown): object {
    if (typeof id !== "string") return fail("value", "Identifiant de bloc shared requis.");
    const values = valueCopy(proposed);
    if (values === null || typeof values !== "object" || Array.isArray(values)) return fail("value", "Espaces shared : dictionnaire requis.");
    if (size(values) > SHARED_LIMITS.bytes) return fail("value", "Publication shared trop volumineuse.");
    const digest = createHash("sha256").update(JSON.stringify(values)).digest("hex");
    const receipt = this.receipts.get(id);
    if (receipt) {
      if (receipt.owner !== actor) return fail("permission", "Ce bloc shared appartient à un autre agent.");
      if (receipt.digest !== digest) return fail("value", "Publication shared répétée avec un contenu différent.");
      return receipt.result;
    }
    const tx = this.transactions.get(id);
    if (!tx || tx.expires <= Date.now()) { this.transactions.delete(id); return fail("conflict", "Bloc shared inconnu, terminé ou expiré."); }
    if (tx.owner !== actor) return fail("permission", "Ce bloc shared appartient à un autre agent.");
    // A failed attempt also ends the transaction. Re-open to get a current snapshot.
    this.transactions.delete(id);
    if (Object.keys(values).some(name => !tx.versions.has(name))) return fail("value", "Modification d'un espace non sélectionné.");
    const conflicts: string[] = [], changed: string[] = [];
    for (const [name, version] of tx.versions) {
      this.permission(actor, name);
      const current = this.rows.get(name);
      if ((current?.version ?? 0) !== version) conflicts.push(name);
    }
    if (conflicts.length) return fail("conflict", `Espaces modifiés depuis la lecture : ${conflicts.join(", ")}.`, conflicts);
    for (const name of tx.versions.keys()) {
      const right = this.permission(actor, name), current = this.rows.get(name);
      const next = Object.hasOwn(values, name) ? values[name] : undefined;
      if (!isDeepStrictEqual(current?.value, next)) {
        if (right === "read" || (right === "append" && !appendOnly(current?.value, next))) return fail("permission", `Modification interdite dans l'espace ${name} (${right}).`, [name]);
        changed.push(name);
      }
    }
    const future = new Map(this.rows);
    for (const name of changed) future.set(name, { version: (this.rows.get(name)?.version ?? 0) + 1, value: Object.hasOwn(values, name) ? values[name] : undefined });
    if (future.size > SHARED_LIMITS.spaces || size(Object.fromEntries(future)) > SHARED_LIMITS.totalBytes) return fail("value", "Capacité du tableau shared atteinte.");
    for (const name of changed) this.rows.set(name, future.get(name)!);
    const result = { ok: true, versions: Object.fromEntries([...tx.versions.keys()].map(name => [name, this.rows.get(name)?.version ?? 0])) };
    this.receipts.set(id, { owner: actor, digest, result });
    while (this.receipts.size > SHARED_LIMITS.receipts) this.receipts.delete(this.receipts.keys().next().value!);
    if (changed.length) {
      try { this.observe?.({ type: "shared_commit", agentId: actor, transaction: id, sequence: ++this.sequence, spaces: changed, versions: result.versions }); }
      catch { /* Passive tracing cannot undo or misreport an accepted commit. */ }
    }
    return result;
  }
}

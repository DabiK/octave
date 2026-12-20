import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export type SharedPermission = "read" | "append" | "write";
export type SharedAccess = Record<string, SharedPermission>;
type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
type FailureKind = "permission" | "conflict" | "value";
type Row = { version: number; value?: Value };
type Transaction = { owner: string; versions: Map<string, number>; expires: number };
type Receipt = { owner: string; digest: string; result: object };
type Lot = { version: number; owner: string | null; data: { [key: string]: Value } };
type LotTransaction = { space: string; owner: string; expires: number; snapshot: Map<string, Lot> };
type LotConflict = {
  space: string;
  id: string;
  reason: "reserved" | "version_changed";
  expectedVersion: number;
  currentVersion: number;
  current: ReturnType<typeof lotMetadata>;
};

export const SHARED_LIMITS = { spaces: 64, selected: 16, bytes: 1_048_576, totalBytes: 8_388_608,
  depth: 40, openPerAgent: 16, receipts: 512, transactionMs: 300_000, lots: 512 } as const;
const levels: Record<SharedPermission, number> = { read: 1, append: 2, write: 3 };
const validName = (name: string) => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name);
class SharedFailure extends Error {
  readonly kind: FailureKind;
  readonly spaces: string[];
  readonly details?: LotConflict[];
  constructor(kind: FailureKind, message: string, spaces: string[] = [], details?: LotConflict[]) {
    super(message);
    this.kind = kind;
    this.spaces = spaces;
    this.details = details;
  }
}
const fail = (kind: FailureKind, message: string, spaces: string[] = []): never => { throw new SharedFailure(kind, message, spaces); };

function valueCopy(value: unknown, depth = 0): Value {
  if (depth > SHARED_LIMITS.depth) return fail("value", "Shared value nested too deeply.");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => valueCopy(item, depth + 1));
  if (value && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, valueCopy(item, depth + 1)]));
  }
  return fail("value", "shared accepts only finite JSON values.");
}
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

function valueRecord(value: unknown): { [key: string]: Value } {
  const copied = valueCopy(value);
  if (!copied || typeof copied !== "object" || Array.isArray(copied)) return fail("value", "Data dictionary required.");
  return copied;
}

function lotMetadata(id: string, lot: Lot) {
  return { id, version: lot.version, owner: lot.owner, state: lot.owner === null ? "available" : "reserved" };
}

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
  private readonly lots = new Map<string, Map<string, Lot>>();
  private readonly lotTransactions = new Map<string, LotTransaction>();
  private lotBytes = 0;
  private closed = false;
  private sequence = 0;
  private readonly observe?: (event: { type: string; [key: string]: unknown }) => void;
  constructor(observe?: (event: { type: string; [key: string]: unknown }) => void) { this.observe = observe; }

  grant(actor: string, requested: unknown, parent = "main"): SharedAccess {
    if (this.closed) return fail("permission", "Shared session closed.");
    if (!requested || typeof requested !== "object" || Array.isArray(requested)) return fail("value", "access: expected a dictionary mapping space names to read, append or write.");
    const result: SharedAccess = {};
    for (const [name, permission] of Object.entries(requested)) {
      if (!validName(name) || typeof permission !== "string" || !["read", "append", "write"].includes(permission)) return fail("value", "Invalid shared permission.");
      const right = permission as SharedPermission;
      if (parent !== "main" && levels[this.permission(parent, name)] < levels[right]) return fail("permission", `Cannot delegate permission for ${name}.`);
      result[name] = right;
    }
    this.access.set(actor, result);
    return { ...result };
  }

  /**
   * Vue d'ensemble pour les interfaces : noms et versions des espaces, métadonnées des lots, droits des agents.
   * Aucune valeur d'espace ; d'un lot, seul son titre (`title`, sinon `titre`) quand il existe.
   * Le titre n'est pas coupé ici : le masque des secrets doit passer avant toute coupe.
   */
  overview() {
    const title = (lot: Lot) => {
      const value = [lot.data.title, lot.data.titre].find(item => typeof item === "string" && item.trim());
      return typeof value === "string" ? value.trim() : undefined;
    };
    return {
      spaces: Array.from(this.rows, ([name, row]) => ({ name, version: row.version })),
      lots: Array.from(this.lots, ([name, lots]) => ({ name, lots: Array.from(lots, ([id, lot]) => ({ ...lotMetadata(id, lot), ...(title(lot) ? { title: title(lot) } : {}) })) })),
      access: Object.fromEntries(Array.from(this.access, ([actor, access]) => [actor, { ...access }])),
    };
  }

  permissions(actor: string): SharedAccess { return actor === "main" ? { "*": "write" } : { ...this.access.get(actor) }; }

  /** Lecture de version uniquement, avec les mêmes droits que le bloc Python. */
  revision(actor: string, space: string, lot?: string): number | undefined {
    if (this.closed || !validName(space)) return;
    if (actor !== "main" && !Object.hasOwn(this.access.get(actor) ?? {}, space)) return;
    if (lot !== undefined) return this.lots.get(space)?.get(lot)?.version;
    if (!this.lots.has(space)) return this.rows.get(space)?.version ?? 0;
  }

  revoke(actor: string): void {
    this.access.delete(actor);
    for (const [id, tx] of this.transactions) if (tx.owner === actor) this.transactions.delete(id);
    for (const [id, tx] of this.lotTransactions) if (tx.owner === actor) this.lotTransactions.delete(id);
    for (const [id, receipt] of this.receipts) if (receipt.owner === actor) this.receipts.delete(id);
  }

  close(): void {
    this.closed = true;
    this.rows.clear();
    this.access.clear();
    this.transactions.clear();
    this.receipts.clear();
    this.lots.clear();
    this.lotTransactions.clear();
    this.lotBytes = 0;
  }

  handle(actor: string, data: Record<string, unknown>, signal?: AbortSignal): object {
    try {
      signal?.throwIfAborted();
      if (this.closed || (actor !== "main" && !this.access.has(actor))) return fail("permission", "Inactive shared agent or closed session.");
      const cellId = typeof data.cellId === "string" && /^cell-[1-9][0-9]{0,15}$/.test(data.cellId) ? data.cellId : undefined;
      if (data.type === "shared.begin") return { ok: true, ...this.begin(actor, data.spaces) };
      if (data.type === "shared.commit") return this.commit(actor, data.transaction, data.values, cellId);
      if (data.type === "shared.lots.create") return this.createLots(actor, data.space, data.values);
      if (data.type === "shared.lots.list") {
        const { lots } = this.lotSpace(actor, data.space);
        return { ok: true, lots: Array.from(lots, ([id, lot]) => lotMetadata(id, lot)) };
      }
      if (data.type === "shared.lots.begin") return this.beginLots(actor, data.space, data.ids);
      if (data.type === "shared.lots.commit") {
        if (Object.keys(data).some(key => !["type", "transaction", "values", "actions", "cellId", "detached"].includes(key))) return fail("value", "Lot publication accepts only transaction, values, actions and cellId.");
        return this.commitLots(actor, data.transaction, data.values, data.actions, cellId);
      }
      if (data.type === "shared.abort") {
        if (typeof data.transaction !== "string") return fail("value", "Block ID required.");
        const tx = this.transactions.get(data.transaction) ?? this.lotTransactions.get(data.transaction);
        if (tx && tx.owner !== actor) return fail("permission", "This shared block belongs to another agent.");
        this.transactions.delete(data.transaction);
        this.lotTransactions.delete(data.transaction);
        return { ok: true };
      }
      return fail("value", "Unknown shared operation.");
    } catch (error) {
      if (!(error instanceof SharedFailure)) throw error;
      return { ok: false, error: { kind: error.kind, message: error.message, spaces: error.spaces, ...(error.details ? { details: error.details } : {}) } };
    }
  }

  private permission(actor: string, name: string): SharedPermission {
    if (actor === "main") return "write";
    const access = this.access.get(actor);
    const permission = access && Object.hasOwn(access, name) ? access[name] : undefined;
    if (!permission) return fail("permission", `Access denied to shared space ${name}.`, [name]);
    return permission;
  }

  private lotSpace(actor: string, space: unknown) {
    if (typeof space !== "string" || !validName(space)) return fail("value", "Invalid lot board name.");
    const right = this.permission(actor, space);
    const lots = this.lots.get(space);
    if (!lots) return fail("value", `Unknown lot board: ${space}.`);
    return { space, right, lots };
  }

  private createLots(actor: string, space: unknown, values: unknown) {
    if (actor !== "main") return fail("permission", "Only the main agent can create lots.");
    if (typeof space !== "string" || !validName(space) || this.rows.has(space)) return fail("value", "Invalid lot board name or name already used by a regular space.");
    const lots = this.lots.get(space) ?? new Map<string, Lot>();
    const entries = Object.entries(valueRecord(values));
    if (!entries.length || entries.length + lots.size > SHARED_LIMITS.lots) return fail("value", "Invalid number of lots.");
    if (!this.lots.has(space) && this.rows.size + this.lots.size >= SHARED_LIMITS.spaces) return fail("value", "Shared board capacity reached.");
    const added = entries.map(([id, value]) => {
      if (!validName(id) || lots.has(id)) return fail("value", `Invalid or duplicate lot ID: ${id}.`);
      return [id, { version: 1, owner: null, data: valueRecord(value) }] as const;
    });
    const bytes = size(added);
    if (bytes > SHARED_LIMITS.bytes || this.lotBytes + bytes > SHARED_LIMITS.totalBytes) return fail("value", "Lot data capacity reached.");
    for (const [id, lot] of added) lots.set(id, lot);
    this.lotBytes += bytes;
    this.lots.set(space, lots);
    return { ok: true, lots: added.map(([id, lot]) => lotMetadata(id, lot)) };
  }

  private beginLots(actor: string, name: unknown, ids: unknown) {
    const { space, lots } = this.lotSpace(actor, name);
    if (!Array.isArray(ids) || !ids.length || ids.length > SHARED_LIMITS.selected
      || !ids.every(id => typeof id === "string" && validName(id)) || new Set(ids).size !== ids.length) {
      return fail("value", "Select 1 to 16 distinct lot IDs.");
    }
    const now = Date.now();
    for (const [id, tx] of this.lotTransactions) if (tx.expires <= now) this.lotTransactions.delete(id);
    if ([...this.lotTransactions.values()].filter(tx => tx.owner === actor).length >= SHARED_LIMITS.openPerAgent) return fail("value", "Too many open lot blocks.");
    const rows = ids.map((id: string) => {
      const lot = lots.get(id);
      if (!lot) return fail("value", `Unknown lot: ${id}.`);
      return [id, lot] as const;
    });
    const snapshot = Object.fromEntries(rows.map(([id, lot]) => [id, { ...lotMetadata(id, lot), data: structuredClone(lot.data) }]));
    if (size(snapshot) > SHARED_LIMITS.bytes) return fail("value", "Lot snapshot too large.");
    const transaction = randomUUID();
    this.lotTransactions.set(transaction, { space, owner: actor, expires: now + SHARED_LIMITS.transactionMs,
      snapshot: new Map(rows) });
    return { ok: true, transaction, lots: snapshot };
  }

  private commitLots(actor: string, id: unknown, proposed: unknown, requested: unknown, cellId?: string) {
    if (typeof id !== "string") return fail("value", "Lot block ID required.");
    const values = valueRecord(proposed), actions = valueRecord(requested);
    if (size([values, actions]) > SHARED_LIMITS.bytes) return fail("value", "Lot publication too large.");
    const digest = createHash("sha256").update(JSON.stringify(["lots", values, actions])).digest("hex");
    const replay = this.replay(actor, id, digest);
    if (replay) return replay;
    const tx = this.lotTransactions.get(id);
    if (!tx || tx.expires <= Date.now()) { this.lotTransactions.delete(id); return fail("conflict", "Unknown, completed or expired lot block."); }
    if (tx.owner !== actor) return fail("permission", "This lot block belongs to another agent.");
    this.lotTransactions.delete(id);
    const { right, lots } = this.lotSpace(actor, tx.space);
    if ([...Object.keys(values), ...Object.keys(actions)].some(key => !tx.snapshot.has(key))) return fail("value", "Cannot modify an unselected lot.");
    const conflicts: LotConflict[] = [], changed = new Map<string, Lot>();
    let delta = 0;
    for (const [key, base] of tx.snapshot) {
      const expectedVersion = base.version;
      const lot = lots.get(key)!;
      const action = Object.hasOwn(actions, key) ? actions[key] : undefined;
      if (action !== undefined && action !== "reserve" && action !== "release") return fail("value", "Unknown lot action.");
      const data = Object.hasOwn(values, key) ? valueRecord(values[key]) : base.data;
      const edits = !isDeepStrictEqual(base.data, data);
      const writing = action !== undefined || edits;
      if (writing && right !== "write") return fail("permission", `Writing to ${tx.space} is forbidden.`, [tx.space]);
      const reserved = lot.owner !== null && (action === "reserve" || (writing && actor !== "main" && lot.owner !== actor));
      if (reserved || lot.version !== expectedVersion) {
        conflicts.push({ space: tx.space, id: key, reason: reserved ? "reserved" : "version_changed",
          expectedVersion, currentVersion: lot.version, current: lotMetadata(key, lot) });
      } else if (writing) {
        const owner = action === "reserve" ? actor : action === "release" ? null : lot.owner;
        if (edits || owner !== lot.owner) {
          const next = { version: lot.version + 1, owner, data };
          changed.set(key, next);
          delta += size(next) - size(lot);
        }
      }
    }
    if (conflicts.length) throw new SharedFailure("conflict", `Lots changed or reserved in ${tx.space}.`, [tx.space], conflicts);
    if (this.lotBytes + delta > SHARED_LIMITS.totalBytes) return fail("value", "Lot data capacity reached.");
    for (const [key, lot] of changed) lots.set(key, lot);
    this.lotBytes += delta;
    const result = { ok: true, lots: Array.from(changed, ([key, lot]) => lotMetadata(key, lot)) };
    this.remember(actor, id, digest, result);
    if (changed.size && this.observe) this.traceCommit(actor, id, [tx.space], cellId, {
      lotVersions: Object.fromEntries(Array.from(changed, ([key, lot]) => [key, lot.version])), bytes: { [tx.space]: size([...lots]) },
    });
    return result;
  }

  private begin(actor: string, spaces: unknown): object {
    if (!Array.isArray(spaces) || !spaces.length || spaces.length > SHARED_LIMITS.selected
      || !spaces.every(name => typeof name === "string" && validName(name)) || new Set(spaces).size !== spaces.length) {
      return fail("value", "shared: select 1 to 16 distinct space names.");
    }
    for (const [id, tx] of this.transactions) if (tx.expires <= Date.now()) this.transactions.delete(id);
    if ([...this.transactions.values()].filter(tx => tx.owner === actor).length >= SHARED_LIMITS.openPerAgent) return fail("value", "Too many open shared blocks.");
    const versions = new Map<string, number>(), values: Record<string, Value> = {};
    for (const name of spaces as string[]) {
      this.permission(actor, name);
      if (this.lots.has(name)) return fail("value", `Use shared.lots for ${name}.`);
      const row = this.rows.get(name);
      versions.set(name, row?.version ?? 0);
      if (row?.value !== undefined) Object.defineProperty(values, name, { value: structuredClone(row.value), enumerable: true, writable: true, configurable: true });
    }
    if (size(values) > SHARED_LIMITS.bytes) return fail("value", "Shared snapshot too large. Select fewer spaces or use references.");
    const transaction = randomUUID();
    this.transactions.set(transaction, { owner: actor, versions, expires: Date.now() + SHARED_LIMITS.transactionMs });
    return { transaction, values, versions: Object.fromEntries(versions) };
  }

  private commit(actor: string, id: unknown, proposed: unknown, cellId?: string): object {
    if (typeof id !== "string") return fail("value", "Shared block ID required.");
    const values = valueCopy(proposed);
    if (values === null || typeof values !== "object" || Array.isArray(values)) return fail("value", "Shared spaces require a dictionary.");
    if (size(values) > SHARED_LIMITS.bytes) return fail("value", "Shared publication too large.");
    const digest = createHash("sha256").update(JSON.stringify(values)).digest("hex");
    const replay = this.replay(actor, id, digest);
    if (replay) return replay;
    const tx = this.transactions.get(id);
    if (!tx || tx.expires <= Date.now()) { this.transactions.delete(id); return fail("conflict", "Unknown, completed or expired shared block."); }
    if (tx.owner !== actor) return fail("permission", "This shared block belongs to another agent.");
    // A failed attempt also ends the transaction. Re-open to get a current snapshot.
    this.transactions.delete(id);
    if (Object.keys(values).some(name => !tx.versions.has(name))) return fail("value", "Cannot modify an unselected space.");
    const conflicts: string[] = [], changed: string[] = [];
    for (const [name, version] of tx.versions) {
      this.permission(actor, name);
      if (this.lots.has(name)) return fail("conflict", `Space ${name} is now a lot board.`, [name]);
      const current = this.rows.get(name);
      if ((current?.version ?? 0) !== version) conflicts.push(name);
    }
    if (conflicts.length) return fail("conflict", `Spaces changed since the last read: ${conflicts.join(", ")}.`, conflicts);
    for (const name of tx.versions.keys()) {
      const right = this.permission(actor, name), current = this.rows.get(name);
      const next = Object.hasOwn(values, name) ? values[name] : undefined;
      if (!isDeepStrictEqual(current?.value, next)) {
        if (right === "read" || (right === "append" && !appendOnly(current?.value, next))) return fail("permission", `Modification denied in space ${name} (${right}).`, [name]);
        changed.push(name);
      }
    }
    const future = new Map(this.rows);
    for (const name of changed) future.set(name, { version: (this.rows.get(name)?.version ?? 0) + 1, value: Object.hasOwn(values, name) ? values[name] : undefined });
    if (future.size + this.lots.size > SHARED_LIMITS.spaces || size(Object.fromEntries(future)) > SHARED_LIMITS.totalBytes) return fail("value", "Shared board capacity reached.");
    for (const name of changed) this.rows.set(name, future.get(name)!);
    const result = { ok: true, versions: Object.fromEntries([...tx.versions.keys()].map(name => [name, this.rows.get(name)?.version ?? 0])) };
    this.remember(actor, id, digest, result);
    if (changed.length && this.observe) this.traceCommit(actor, id, changed, cellId, { versions: result.versions,
      bytes: Object.fromEntries(changed.map(name => [name, Object.hasOwn(values, name) ? size(values[name]) : 0])) });
    return result;
  }

  private replay(actor: string, id: string, digest: string) {
    const receipt = this.receipts.get(id);
    if (!receipt) return undefined;
    if (receipt.owner !== actor) return fail("permission", "This shared block belongs to another agent.");
    if (receipt.digest !== digest) return fail("value", "Repeated shared publication with different content.");
    return receipt.result;
  }

  private remember(actor: string, id: string, digest: string, result: object) {
    this.receipts.set(id, { owner: actor, digest, result });
    while (this.receipts.size > SHARED_LIMITS.receipts) this.receipts.delete(this.receipts.keys().next().value!);
  }

  private traceCommit(actor: string, id: string, spaces: string[], cellId: string | undefined, metadata: object) {
    try { this.observe?.({ type: "shared_commit", agentId: actor, transaction: id, sequence: ++this.sequence, spaces,
      ...(cellId ? { cellId } : {}), ...metadata }); }
    catch { /* Passive tracing cannot undo or misreport an accepted commit. */ }
  }
}

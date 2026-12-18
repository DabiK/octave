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

function valueRecord(value: unknown): { [key: string]: Value } {
  const copied = valueCopy(value);
  if (!copied || typeof copied !== "object" || Array.isArray(copied)) return fail("value", "Dictionnaire de données requis.");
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
      if (this.closed || (actor !== "main" && !this.access.has(actor))) return fail("permission", "Agent shared inactif ou session fermée.");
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
        if (Object.keys(data).some(key => !["type", "transaction", "values", "actions", "cellId", "detached"].includes(key))) return fail("value", "Publication de lots : seuls transaction, values, actions et cellId sont acceptés.");
        return this.commitLots(actor, data.transaction, data.values, data.actions, cellId);
      }
      if (data.type === "shared.abort") {
        if (typeof data.transaction !== "string") return fail("value", "Identifiant de bloc requis.");
        const tx = this.transactions.get(data.transaction) ?? this.lotTransactions.get(data.transaction);
        if (tx && tx.owner !== actor) return fail("permission", "Ce bloc shared appartient à un autre agent.");
        this.transactions.delete(data.transaction);
        this.lotTransactions.delete(data.transaction);
        return { ok: true };
      }
      return fail("value", "Opération shared inconnue.");
    } catch (error) {
      if (!(error instanceof SharedFailure)) throw error;
      return { ok: false, error: { kind: error.kind, message: error.message, spaces: error.spaces, ...(error.details ? { details: error.details } : {}) } };
    }
  }

  private permission(actor: string, name: string): SharedPermission {
    if (actor === "main") return "write";
    const access = this.access.get(actor);
    const permission = access && Object.hasOwn(access, name) ? access[name] : undefined;
    if (!permission) return fail("permission", `Espace shared non autorisé : ${name}.`, [name]);
    return permission;
  }

  private lotSpace(actor: string, space: unknown) {
    if (typeof space !== "string" || !validName(space)) return fail("value", "Nom de tableau de lots invalide.");
    const right = this.permission(actor, space);
    const lots = this.lots.get(space);
    if (!lots) return fail("value", `Tableau de lots inconnu : ${space}.`);
    return { space, right, lots };
  }

  private createLots(actor: string, space: unknown, values: unknown) {
    if (actor !== "main") return fail("permission", "Seul le principal peut créer les lots.");
    if (typeof space !== "string" || !validName(space) || this.rows.has(space)) return fail("value", "Nom de tableau de lots invalide ou utilisé par un espace classique.");
    const lots = this.lots.get(space) ?? new Map<string, Lot>();
    const entries = Object.entries(valueRecord(values));
    if (!entries.length || entries.length + lots.size > SHARED_LIMITS.lots) return fail("value", "Nombre de lots invalide.");
    if (!this.lots.has(space) && this.rows.size + this.lots.size >= SHARED_LIMITS.spaces) return fail("value", "Capacité du tableau shared atteinte.");
    const added = entries.map(([id, value]) => {
      if (!validName(id) || lots.has(id)) return fail("value", `Identifiant de lot invalide ou existant : ${id}.`);
      return [id, { version: 1, owner: null, data: valueRecord(value) }] as const;
    });
    const bytes = size(added);
    if (bytes > SHARED_LIMITS.bytes || this.lotBytes + bytes > SHARED_LIMITS.totalBytes) return fail("value", "Capacité de données des lots atteinte.");
    for (const [id, lot] of added) lots.set(id, lot);
    this.lotBytes += bytes;
    this.lots.set(space, lots);
    return { ok: true, lots: added.map(([id, lot]) => lotMetadata(id, lot)) };
  }

  private beginLots(actor: string, name: unknown, ids: unknown) {
    const { space, lots } = this.lotSpace(actor, name);
    if (!Array.isArray(ids) || !ids.length || ids.length > SHARED_LIMITS.selected
      || !ids.every(id => typeof id === "string" && validName(id)) || new Set(ids).size !== ids.length) {
      return fail("value", "Sélectionner de 1 à 16 identifiants de lot distincts.");
    }
    const now = Date.now();
    for (const [id, tx] of this.lotTransactions) if (tx.expires <= now) this.lotTransactions.delete(id);
    if ([...this.lotTransactions.values()].filter(tx => tx.owner === actor).length >= SHARED_LIMITS.openPerAgent) return fail("value", "Trop de blocs de lots ouverts.");
    const rows = ids.map((id: string) => {
      const lot = lots.get(id);
      if (!lot) return fail("value", `Lot inconnu : ${id}.`);
      return [id, lot] as const;
    });
    const snapshot = Object.fromEntries(rows.map(([id, lot]) => [id, { ...lotMetadata(id, lot), data: structuredClone(lot.data) }]));
    if (size(snapshot) > SHARED_LIMITS.bytes) return fail("value", "Instantané de lots trop volumineux.");
    const transaction = randomUUID();
    this.lotTransactions.set(transaction, { space, owner: actor, expires: now + SHARED_LIMITS.transactionMs,
      snapshot: new Map(rows) });
    return { ok: true, transaction, lots: snapshot };
  }

  private commitLots(actor: string, id: unknown, proposed: unknown, requested: unknown, cellId?: string) {
    if (typeof id !== "string") return fail("value", "Identifiant de bloc de lots requis.");
    const values = valueRecord(proposed), actions = valueRecord(requested);
    if (size([values, actions]) > SHARED_LIMITS.bytes) return fail("value", "Publication de lots trop volumineuse.");
    const digest = createHash("sha256").update(JSON.stringify(["lots", values, actions])).digest("hex");
    const replay = this.replay(actor, id, digest);
    if (replay) return replay;
    const tx = this.lotTransactions.get(id);
    if (!tx || tx.expires <= Date.now()) { this.lotTransactions.delete(id); return fail("conflict", "Bloc de lots inconnu, terminé ou expiré."); }
    if (tx.owner !== actor) return fail("permission", "Ce bloc de lots appartient à un autre agent.");
    this.lotTransactions.delete(id);
    const { right, lots } = this.lotSpace(actor, tx.space);
    if ([...Object.keys(values), ...Object.keys(actions)].some(key => !tx.snapshot.has(key))) return fail("value", "Modification d’un lot non sélectionné.");
    const conflicts: LotConflict[] = [], changed = new Map<string, Lot>();
    let delta = 0;
    for (const [key, base] of tx.snapshot) {
      const expectedVersion = base.version;
      const lot = lots.get(key)!;
      const action = Object.hasOwn(actions, key) ? actions[key] : undefined;
      if (action !== undefined && action !== "reserve" && action !== "release") return fail("value", "Action de lot inconnue.");
      const data = Object.hasOwn(values, key) ? valueRecord(values[key]) : base.data;
      const edits = !isDeepStrictEqual(base.data, data);
      const writing = action !== undefined || edits;
      if (writing && right !== "write") return fail("permission", `Écriture interdite dans ${tx.space}.`, [tx.space]);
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
    if (conflicts.length) throw new SharedFailure("conflict", `Lots modifiés ou réservés dans ${tx.space}.`, [tx.space], conflicts);
    if (this.lotBytes + delta > SHARED_LIMITS.totalBytes) return fail("value", "Capacité de données des lots atteinte.");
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
      return fail("value", "shared : sélectionner de 1 à 16 noms d'espaces distincts.");
    }
    for (const [id, tx] of this.transactions) if (tx.expires <= Date.now()) this.transactions.delete(id);
    if ([...this.transactions.values()].filter(tx => tx.owner === actor).length >= SHARED_LIMITS.openPerAgent) return fail("value", "Trop de blocs shared ouverts.");
    const versions = new Map<string, number>(), values: Record<string, Value> = {};
    for (const name of spaces as string[]) {
      this.permission(actor, name);
      if (this.lots.has(name)) return fail("value", `Utiliser shared.lots pour ${name}.`);
      const row = this.rows.get(name);
      versions.set(name, row?.version ?? 0);
      if (row?.value !== undefined) Object.defineProperty(values, name, { value: structuredClone(row.value), enumerable: true, writable: true, configurable: true });
    }
    if (size(values) > SHARED_LIMITS.bytes) return fail("value", "Instantané shared trop volumineux ; sélectionner moins d'espaces ou utiliser des références.");
    const transaction = randomUUID();
    this.transactions.set(transaction, { owner: actor, versions, expires: Date.now() + SHARED_LIMITS.transactionMs });
    return { transaction, values, versions: Object.fromEntries(versions) };
  }

  private commit(actor: string, id: unknown, proposed: unknown, cellId?: string): object {
    if (typeof id !== "string") return fail("value", "Identifiant de bloc shared requis.");
    const values = valueCopy(proposed);
    if (values === null || typeof values !== "object" || Array.isArray(values)) return fail("value", "Espaces shared : dictionnaire requis.");
    if (size(values) > SHARED_LIMITS.bytes) return fail("value", "Publication shared trop volumineuse.");
    const digest = createHash("sha256").update(JSON.stringify(values)).digest("hex");
    const replay = this.replay(actor, id, digest);
    if (replay) return replay;
    const tx = this.transactions.get(id);
    if (!tx || tx.expires <= Date.now()) { this.transactions.delete(id); return fail("conflict", "Bloc shared inconnu, terminé ou expiré."); }
    if (tx.owner !== actor) return fail("permission", "Ce bloc shared appartient à un autre agent.");
    // A failed attempt also ends the transaction. Re-open to get a current snapshot.
    this.transactions.delete(id);
    if (Object.keys(values).some(name => !tx.versions.has(name))) return fail("value", "Modification d'un espace non sélectionné.");
    const conflicts: string[] = [], changed: string[] = [];
    for (const [name, version] of tx.versions) {
      this.permission(actor, name);
      if (this.lots.has(name)) return fail("conflict", `L’espace ${name} est devenu un tableau de lots.`, [name]);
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
    if (future.size + this.lots.size > SHARED_LIMITS.spaces || size(Object.fromEntries(future)) > SHARED_LIMITS.totalBytes) return fail("value", "Capacité du tableau shared atteinte.");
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
    if (receipt.owner !== actor) return fail("permission", "Ce bloc shared appartient à un autre agent.");
    if (receipt.digest !== digest) return fail("value", "Publication shared répétée avec un contenu différent.");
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

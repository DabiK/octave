import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import type { BotStore } from "../bot/store.ts";
export type PluginStore = Pick<BotStore, "directory" | "meta" | "setMeta" | "write">;
import { privateEntry, publishPrivate } from "../private-entry.ts";
import { systemVault, type PluginVault } from "./vault.ts";

// Un seul instantané par bot, sans historique en clair ni copies des imports. Le coffre
// ne contient que la clé de ce bot ; le secret de récupération ne quitte pas la dérivation.
const magic = Buffer.from("OCTPLG01"), limit = 4 * 1024 * 1024;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const unavailable = () => new AgentRunError("Plugin settings are damaged or not private. No imported server will run.");
function derive(phrase: unknown, salt: Buffer) {
  if (typeof phrase !== "string" || phrase.trim().length < 16 || phrase.length > 512)
    throw new AgentRunError("Use a recovery phrase of 16 to 512 characters.");
  return new Promise<Buffer>((ok, fail) => scrypt(phrase, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 },
    (error, key) => error ? fail(unavailable()) : ok(key)));
}

export class PluginArchive {
  private readonly store: PluginStore;
  private readonly vault: PluginVault;
  private readonly file: string;
  private key?: Buffer;
  private salt = randomBytes(16);
  private version?: string;
  damaged = false;
  cleanup = false;
  constructor(store: PluginStore, vault: PluginVault = systemVault) {
    this.store = store; this.vault = vault;
    this.file = resolve(store.directory, "plugins.enc");
  }
  get state() { return this.damaged ? "damaged" : !this.key ? this.version ? "locked" : "new" : "saved"; }
  private accountFor(salt: Buffer) { return digest(Buffer.concat([magic, salt, Buffer.from(this.file)])); }
  private get account() { return this.accountFor(this.salt); }
  private read(file = this.file) {
    privateEntry(this.store.directory, true);
    if (!privateEntry(file, false, true)) return;
    const info = lstatSync(file);
    if (info.nlink !== 1 || info.size > limit || info.size < 53) throw unavailable();
    const bytes = readFileSync(file);
    if (!bytes.subarray(0, 8).equals(magic)) throw unavailable();
    return bytes;
  }
  private stage(version: string) {
    if (!/^[0-9a-f]{64}$/.test(version)) throw unavailable();
    return join(this.store.directory, `.plugins-${version}`);
  }
  private recover() {
    const bytes = this.read();
    // Le service est l'unique rédacteur. Éliminer les publications abandonnées avant
    // validation SQLite, uniquement privées, complètes et nommées par leur propre somme.
    for (const name of readdirSync(this.store.directory)) {
      const id = /^\.plugins-([0-9a-f]{64})$/.exec(name)?.[1];
      if (!id || id === this.version) continue;
      try {
        const path = this.stage(id), stale = this.read(path);
        if (stale && digest(stale) === id) rmSync(path);
      } catch { /* Un temporaire incomplet et non référencé ne décide pas de l'accès. */ }
    }
    const deleting = this.store.meta("pluginsDeleting");
    if (deleting) {
      if (this.version || bytes && digest(bytes) !== deleting) throw unavailable();
      if (bytes) rmSync(this.file);
      this.store.setMeta("pluginsDeleting", undefined);
      return;
    }
    if ((bytes && digest(bytes)) === this.version) return bytes;
    if (!this.version) throw unavailable();
    const staged = this.stage(this.version), next = this.read(staged);
    if (!next || digest(next) !== this.version) throw unavailable();
    publishPrivate(staged, this.file, true);
    return next;
  }
  private decrypt(bytes: Buffer, key: Buffer): unknown {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(24, 36));
    decipher.setAAD(Buffer.from(this.account)); decipher.setAuthTag(bytes.subarray(36, 52));
    const data = Buffer.concat([decipher.update(bytes.subarray(52)), decipher.final()]);
    try { return JSON.parse(data.toString("utf8")); } finally { data.fill(0); }
  }
  async open(phrase?: string): Promise<unknown> {
    let key: Buffer | undefined;
    try {
      this.version = this.store.meta("pluginsChecksum");
      const bytes = this.recover();
      if (!bytes) return;
      this.salt = Buffer.from(bytes.subarray(8, 24));
      key = phrase === undefined ? await this.vault.read(this.account).catch(() => undefined) : await derive(phrase, this.salt);
      if (!key) return;
      const data = this.decrypt(bytes, key);
      if (phrase !== undefined) await this.remember(key);
      this.key = key;
      return data;
    } catch {
      key?.fill(0);
      if (phrase !== undefined) throw new AgentRunError("Cannot unlock plugins. Check the recovery phrase, system vault and private storage.");
      this.damaged = true;
    }
  }
  /** Sans phrase, seule la clé du coffre ouvre ces réglages. */
  get recoverable() { return this.store.meta("pluginsRecovery") !== "none"; }
  async create(phrase?: unknown) {
    if (this.state !== "new") throw unavailable();
    const key = phrase === undefined ? randomBytes(32) : await derive(phrase, this.salt);
    try {
      await this.remember(key);
      this.key = key;
      this.store.setMeta("pluginsRecovery", phrase === undefined ? "none" : undefined);
    } catch (error) {
      key.fill(0);
      await this.vault.remove(this.account).catch(() => false);
      this.salt = randomBytes(16);
      throw error;
    }
  }
  private async remember(key: Buffer) {
    // A phrase recovers a missing key; it never substitutes for a working vault.
    const saved = await this.vault.save(this.account, key).catch(() => false);
    const copy = saved ? await this.vault.read(this.account).catch(() => undefined) : undefined;
    const verified = copy?.equals(key);
    copy?.fill(0);
    if (!verified) throw new AgentRunError("A working system vault is required for imports. Check your keychain or Secret Service.");
  }
  /** Repartir de zéro quand la clé est perdue : les réglages chiffrés sont illisibles pour tout le monde. */
  async reset() {
    if (this.state !== "locked") throw unavailable();
    const bytes = this.read();
    if (!bytes || digest(bytes) !== this.version) throw unavailable();
    this.forget();
    await this.retryCleanup();
  }
  private forget() {
    this.store.write(() => {
      this.store.setMeta("pluginsChecksum", undefined);
      this.store.setMeta("pluginsDeleting", this.version);
      this.store.setMeta("pluginsForget", [...this.forgotten(), this.salt.toString("hex")].join(","));
    });
    rmSync(this.file);
    this.store.setMeta("pluginsDeleting", undefined);
    this.store.setMeta("pluginsRecovery", undefined);
    this.close(); this.salt = randomBytes(16); this.version = undefined;
  }
  async forgetBot() {
    if (this.version) await this.vault.remove(this.account).catch(() => false);
    await this.retryCleanup();
  }
  private forgotten() {
    const salts = this.store.meta("pluginsForget")?.split(",") ?? [];
    if (!salts.every(s => /^[0-9a-f]{32}$/.test(s))) throw unavailable();
    return salts;
  }
  async retryCleanup() {
    const pending = this.forgotten();
    this.cleanup = pending.length > 0;
    for (const salt of pending) {
      if (await this.vault.remove(this.accountFor(Buffer.from(salt, "hex"))).catch(() => false)) {
        const remaining = this.forgotten().filter(id => id !== salt);
        this.store.setMeta("pluginsForget", remaining.join(",") || undefined);
        this.cleanup = remaining.length > 0;
      }
    }
  }
  // Une fois la somme validée dans SQLite, seule la nouvelle version est admissible.
  // Après interruption, recover() termine le renommage ou la suppression en attente.
  save(rows: unknown[]) {
    if (!this.key || this.damaged) throw unavailable();
    let temp: string | undefined;
    try {
      const old = this.read();
      if ((old && digest(old)) !== this.version || this.store.meta("pluginsChecksum") !== this.version) throw unavailable();
      if (!rows.length) {
        this.forget();
        return;
      }
      const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.key, iv);
      cipher.setAAD(Buffer.from(this.account));
      const payload = cipher.update(JSON.stringify(rows), "utf8"); cipher.final();
      const bytes = Buffer.concat([magic, this.salt, iv, cipher.getAuthTag(), payload]);
      if (bytes.length > limit) throw unavailable();
      const version = digest(bytes), stage = this.stage(version);
      writeFileSync(stage, bytes, { mode: 0o600, flag: "wx", flush: true });
      temp = stage;
      privateEntry(stage, false);
      this.store.setMeta("pluginsChecksum", version);
      this.version = version;
      temp = undefined;
      publishPrivate(stage, this.file, true);
    } catch {
      this.damaged = true; throw unavailable();
    } finally { try { if (temp) rmSync(temp, { force: true }); } catch { /* chiffré */ } }
  }
  close() { this.key?.fill(0); this.key = undefined; }
}

// Base d'un bot : un seul fichier SQLite, ouvert par son moteur et par le service de l'interface. Les règles vivent dans les
// modules voisins ; ici, le schéma, les transactions et la lecture des réglages.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";
import type { BotSettings, NotificationKind } from "../../gui/bot-contract.ts";
import { AgentRunError } from "../agent-run.ts";
import { ensurePrivateDirectory, privateEntry } from "../private-entry.ts";

/** Une étape par version. Une base ancienne reçoit celles qui lui manquent ; une étape publiée ne change plus. */
const SCHEMAS = [`
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE facts (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, text TEXT NOT NULL, subject TEXT NOT NULL, kind TEXT NOT NULL,
  trust TEXT NOT NULL, author TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', essential TEXT NOT NULL DEFAULT 'no',
  created_at TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT, superseded_by TEXT, merged_from TEXT,
  source_label TEXT NOT NULL, source_at TEXT NOT NULL, source_session TEXT, source_exchange INTEGER,
  reads INTEGER NOT NULL DEFAULT 0, last_read_at TEXT, version INTEGER NOT NULL DEFAULT 1) STRICT;
CREATE INDEX facts_by_subject ON facts (status, subject);
CREATE VIRTUAL TABLE facts_text USING fts5 (text, subject, content='facts', content_rowid='seq', tokenize="unicode61 remove_diacritics 2");
CREATE TRIGGER facts_insert AFTER INSERT ON facts BEGIN INSERT INTO facts_text (rowid, text, subject) VALUES (new.seq, new.text, new.subject); END;
CREATE TRIGGER facts_delete AFTER DELETE ON facts BEGIN INSERT INTO facts_text (facts_text, rowid, text, subject) VALUES ('delete', old.seq, old.text, old.subject); END;
CREATE TRIGGER facts_update AFTER UPDATE OF text, subject ON facts BEGIN
  INSERT INTO facts_text (facts_text, rowid, text, subject) VALUES ('delete', old.seq, old.text, old.subject);
  INSERT INTO facts_text (rowid, text, subject) VALUES (new.seq, new.text, new.subject); END;
CREATE TABLE pages (subject TEXT PRIMARY KEY, body TEXT NOT NULL, generated_at TEXT NOT NULL, facts TEXT NOT NULL) STRICT;
CREATE TABLE exchanges (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, origin TEXT NOT NULL, label TEXT NOT NULL, session TEXT,
  request TEXT NOT NULL, reply TEXT, status TEXT NOT NULL) STRICT;
CREATE TABLE goals (id TEXT PRIMARY KEY, title TEXT NOT NULL, why TEXT NOT NULL, done_when TEXT NOT NULL, deadline TEXT, limits TEXT, review TEXT NOT NULL,
  budget INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, next_text TEXT, next_at TEXT, waiting_for TEXT, next_review_at TEXT, trust TEXT NOT NULL DEFAULT 'agent', origin TEXT NOT NULL DEFAULT 'agent', pending INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0, stalled INTEGER NOT NULL DEFAULT 0, reviewed_log INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE goal_log (id INTEGER PRIMARY KEY AUTOINCREMENT, goal TEXT NOT NULL REFERENCES goals (id) ON DELETE CASCADE, at TEXT NOT NULL,
  kind TEXT NOT NULL, text TEXT NOT NULL, source TEXT, trust TEXT NOT NULL DEFAULT 'agent') STRICT;
CREATE TABLE automations (id TEXT PRIMARY KEY, name TEXT NOT NULL, instruction TEXT NOT NULL, type TEXT NOT NULL, expression TEXT, timezone TEXT, at TEXT,
  secret TEXT, enabled INTEGER NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, next_at TEXT, last_at TEXT, last_result TEXT,
  trust TEXT NOT NULL DEFAULT 'agent') STRICT;
CREATE TABLE inbound (id TEXT PRIMARY KEY, at TEXT NOT NULL, source TEXT NOT NULL, origin TEXT NOT NULL, ref TEXT, text TEXT NOT NULL, prompt TEXT NOT NULL,
  status TEXT NOT NULL, deposited INTEGER NOT NULL DEFAULT 0, trust TEXT NOT NULL DEFAULT 'agent') STRICT;
CREATE TABLE channels (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, enabled INTEGER NOT NULL) STRICT;
CREATE TABLE outbound (id TEXT PRIMARY KEY, at TEXT NOT NULL, channel TEXT, channel_name TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL,
  error TEXT, decided_at TEXT, changed_at TEXT NOT NULL, trust TEXT NOT NULL DEFAULT 'agent') STRICT;
CREATE TABLE notifications (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  text TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, view TEXT, ref TEXT) STRICT;
CREATE TABLE passes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL,
  finished_at TEXT, summary TEXT NOT NULL DEFAULT '', operations TEXT NOT NULL DEFAULT '[]', rejected TEXT NOT NULL DEFAULT '[]', cost REAL,
  cursor INTEGER, outside INTEGER, undo TEXT) STRICT;
`, `
CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, changed_at TEXT NOT NULL, title TEXT NOT NULL, mission TEXT NOT NULL, folder TEXT NOT NULL,
  model TEXT, effort TEXT, status TEXT NOT NULL, session TEXT, owed TEXT, questions TEXT NOT NULL DEFAULT '[]', reply TEXT, problem TEXT, trust TEXT NOT NULL,
  wakes INTEGER NOT NULL DEFAULT 0, event TEXT) STRICT;
CREATE TABLE session_orders (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  at TEXT NOT NULL, kind TEXT NOT NULL, text TEXT, question TEXT) STRICT;
`, `
-- Messageries. \`address\` : où répondre, décidé à l'arrivée du message, et effacé quand la personne n'est plus reliée. \`joined\` : message réuni
-- avec un autre, qui porte le tour des deux. \`tried\` : un tour s'est ouvert, le modèle n'a rien répondu, il y en aura un autre.
ALTER TABLE inbound ADD COLUMN address TEXT;
ALTER TABLE inbound ADD COLUMN joined TEXT;
ALTER TABLE inbound ADD COLUMN tried INTEGER NOT NULL DEFAULT 0;
-- D'où la personne a demandé ce travail : la réponse du bot, quand la session finit, y repart.
ALTER TABLE sessions ADD COLUMN link TEXT;
ALTER TABLE sessions ADD COLUMN address TEXT;
-- \`purpose\` : send demandé par l'agent, reply à un message reçu, notice et command écrits par Octave. \`event\` : le message auquel il répond.
ALTER TABLE outbound ADD COLUMN purpose TEXT NOT NULL DEFAULT 'send';
ALTER TABLE outbound ADD COLUMN address TEXT;
ALTER TABLE outbound ADD COLUMN choices TEXT;
ALTER TABLE outbound ADD COLUMN parts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbound ADD COLUMN event TEXT;
CREATE TABLE links (id TEXT PRIMARY KEY, type TEXT NOT NULL UNIQUE, credentials TEXT NOT NULL, account TEXT NOT NULL, person TEXT, linked_at TEXT, address TEXT, cursor TEXT,
  code TEXT, code_until TEXT, tries INTEGER NOT NULL DEFAULT 0, noticed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL) STRICT;
CREATE TABLE choices (seq INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, link TEXT NOT NULL, command TEXT NOT NULL) STRICT;
`, `
ALTER TABLE links ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE links ADD COLUMN mentions INTEGER NOT NULL DEFAULT 0;
CREATE TABLE receipts (link TEXT NOT NULL REFERENCES links(id) ON DELETE CASCADE, event TEXT NOT NULL, PRIMARY KEY(link,event)) STRICT;
CREATE TABLE integrations (type TEXT PRIMARY KEY, account TEXT NOT NULL, credentials TEXT NOT NULL, grants TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0, filter TEXT NOT NULL DEFAULT '', cursor TEXT NOT NULL DEFAULT '', last_sync TEXT, problem TEXT) STRICT;
ALTER TABLE inbound ADD COLUMN route TEXT;
ALTER TABLE choices ADD COLUMN route TEXT;
CREATE TABLE mail_seen (id TEXT PRIMARY KEY, event TEXT) STRICT;
CREATE INDEX mail_pending ON mail_seen(event);
CREATE TABLE mail_drafts (id TEXT PRIMARY KEY, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL) STRICT;
`, `
-- Une incarnation de la liaison, même si la même personne revient au même instant. Les liaisons existantes commencent à zéro.
ALTER TABLE links ADD COLUMN association INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbound ADD COLUMN association INTEGER;
UPDATE outbound SET association = 0 WHERE purpose IN ('command','notice') AND status = 'waiting';
`, `
-- NULL : travail local. -1 : provenance désormais impossible à prouver. Ne jamais déduire celle d'un ancien réveil de la session actuelle.
ALTER TABLE sessions ADD COLUMN association INTEGER;
ALTER TABLE inbound ADD COLUMN link TEXT;
ALTER TABLE inbound ADD COLUMN association INTEGER;
UPDATE sessions SET association = -1 WHERE link IS NOT NULL OR status IN ('starting', 'working');
UPDATE inbound SET association = -1 WHERE origin = 'session';
-- En v3 une adresse de DM conservée appartient encore à la personne reliée. Ne la reprendre que pour la liaison initiale.
UPDATE inbound SET link = ref, association = CASE WHEN EXISTS (
  SELECT 1 FROM links WHERE id = inbound.ref AND address = inbound.address AND person IS NOT NULL AND disabled = 0 AND association = 0
) THEN 0 ELSE -1 END WHERE origin = 'channel';
UPDATE inbound SET status = 'failed' WHERE origin = 'channel' AND association = -1 AND status IN ('waiting', 'working');
`, `
-- L’historique ne garde que les métadonnées. La file privée ne garde les octets que jusqu’à l’issue de l’envoi.
ALTER TABLE outbound ADD COLUMN files TEXT;
CREATE TABLE outbound_files (message TEXT NOT NULL REFERENCES outbound(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(message, position)) STRICT;
CREATE TRIGGER discard_files AFTER UPDATE OF status ON outbound
  WHEN NEW.files IS NOT NULL AND NEW.status NOT IN ('waiting','sending') BEGIN
  DELETE FROM outbound_files WHERE message = NEW.id;
END;
`];

export type Row = Record<string, SQLInputValue>;
export const DEFAULT_SETTINGS: Omit<BotSettings, "name"> = {
  soul: "", folder: "", model: "", effort: "", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, recall: 5,
  consolidation: { model: "", time: "03:00", nightly: true, weekly: true, monthly: true },
  notifications: { desktop: true, muted: [] }, outbox: "ask", sessions: 3,
};
const refuse = (message: string): never => { throw new AgentRunError(message); };
/** Identifiant court : l'agent le recopie dans son code. */
export const shortId = (prefix: string) => `${prefix}_${randomBytes(5).toString("hex")}`;
export const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
};

export class BotStore {
  readonly directory: string;
  readonly now: () => number;
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  private depth = 0;

  /** `create` : seul le service crée un bot. Un moteur lancé sur un dossier inconnu s'arrête. */
  constructor(directory: string, options: { create?: boolean; now?: () => number; /** Attente d'un verrou tenu par l'autre processus, une fois la base ouverte. */ busyMs?: number } = {}) {
    this.directory = directory;
    this.now = options.now ?? Date.now;
    const path = join(directory, "bot.db");
    if (options.create) ensurePrivateDirectory(directory);
    if (!existsSync(path) && !options.create) refuse("This bot does not exist.");
    if (!options.create) privateEntry(directory, true);
    if (process.platform === "win32") {
      for (const suffix of ["", "-wal", "-shm", "-journal"]) privateEntry(path + suffix, false, true);
    }
    this.db = new DatabaseSync(path);
    if (process.platform !== "win32") chmodSync(path, 0o600);
    // secure_delete : un souvenir effacé ne reste pas lisible dans les pages libres du fichier.
    this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;");
    const version = () => Number((this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    if (version() > SCHEMAS.length) refuse("This bot was created by a newer version of Octave.");
    // Une base à jour s'ouvre sans verrou d'écriture : l'autre processus peut être en train d'écrire.
    if (version() < SCHEMAS.length) this.write(() => { for (const step of SCHEMAS.slice(version())) this.db.exec(step); this.db.exec(`PRAGMA user_version = ${SCHEMAS.length}`); });
    if (options.busyMs !== undefined) this.db.exec(`PRAGMA busy_timeout = ${options.busyMs}`);
  }

  /** Vide le journal d'écriture, où une ligne effacée se lit encore. Faux si l'autre processus le tient. */
  scrub(): boolean {
    try { return this.get<{ busy: number }>("PRAGMA wal_checkpoint(TRUNCATE)")?.busy === 0; } catch { return false; }
  }

  iso(time = this.now()): string { return new Date(time).toISOString(); }

  private prepared(sql: string) {
    let statement = this.statements.get(sql);
    if (!statement) this.statements.set(sql, statement = this.db.prepare(sql));
    return statement;
  }
  all<T = Row>(sql: string, ...values: SQLInputValue[]): T[] { return this.prepared(sql).all(...values) as T[]; }
  get<T = Row>(sql: string, ...values: SQLInputValue[]): T | undefined { return this.prepared(sql).get(...values) as T | undefined; }
  /** SQLite coupe un texte à son premier caractère nul : il est retiré avant. */
  run(sql: string, ...values: SQLInputValue[]): number { return Number(this.prepared(sql).run(...values.map(value => typeof value === "string" ? value.replaceAll("\0", "") : value)).changes); }
  insert(table: string, row: Row): void {
    const names = Object.keys(row);
    this.run(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, ...Object.values(row));
  }

  /** Transaction d'écriture : le verrou est pris au début, ce qui est lu dedans ne change pas avant la fin. Une transaction peut en contenir une autre. */
  write<T>(work: () => T): T {
    if (this.depth) return work();
    this.db.exec("BEGIN IMMEDIATE");
    this.depth++;
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* SQLite a déjà annulé. */ }
      throw error;
    } finally { this.depth--; }
  }

  meta(key: string): string | undefined { return this.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)?.value; }
  setMeta(key: string, value: string | undefined): void {
    if (value === undefined) this.run("DELETE FROM meta WHERE key = ?", key);
    else if (this.meta(key) !== value) this.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
  }

  get settings(): BotSettings {
    const saved = JSON.parse(this.meta("settings") ?? "{}") as Partial<BotSettings>;
    return { name: "Bot", ...DEFAULT_SETTINGS, ...saved, consolidation: { ...DEFAULT_SETTINGS.consolidation, ...saved.consolidation },
      notifications: { ...DEFAULT_SETTINGS.notifications, ...saved.notifications } };
  }
  saveSettings(settings: BotSettings): void { this.setMeta("settings", JSON.stringify(settings)); }

  /** Change dès qu'une autre connexion ou celle-ci a écrit. */
  get revision(): string {
    const other = this.get<{ data_version: number }>("PRAGMA data_version")!.data_version;
    return `${other}:${this.get<{ n: number }>("SELECT total_changes() AS n")!.n}`;
  }

  notify(kind: NotificationKind, title: string, text: string, target?: { view: string; id?: string }): void {
    this.insert("notifications", { id: shortId("n"), at: this.iso(), kind, title: oneLine(title, 120), text: text.trim().slice(0, 2000),
      read: this.settings.notifications.muted.includes(kind) ? 1 : 0, view: target?.view ?? null, ref: target?.id ?? null });
  }
  /** Une demande tranchée n'a plus rien à signaler. */
  settleNotifications(ref: string): void { this.run("UPDATE notifications SET read = 1 WHERE ref = ? AND read = 0", ref); }

  close(): void { this.statements.clear(); this.db.close(); }
}

import { validChoices, type BudgetChoices } from "./context-budget.ts";
import { windowsMove } from "./windows-private.ts";
import { privateEntry, UnsafeEntry } from "./private-entry.ts";
import { latestReceipt, priorRequests } from "./execution-store.ts";
import type { Receipt } from "./execution-store.ts";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, readSync, constants, existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { copyFile, mkdir, open, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { AgentRunError } from "./agent-run.ts";
import { ArchiveReader } from "./compaction/archive.ts";
import type { SourceRef } from "./compaction/archive.ts";
import type { CompactMode } from "./compaction/service.ts";
import { EFFORT_LEVELS } from "./models.ts";
import type { RuntimeHistory } from "./python-runtime.ts";
import { COMPACTION_ARCHIVE_MISSING } from "./resume-notice.ts";
import { movedWarning } from "./move/mark.ts";
import { inspectSession, SESSION_ID_PATTERN, sourceFolder } from "./session-log.ts";
import type { SubagentPolicy } from "./subagents.ts";

/** Dossier de travail et système, tels que l'avis de reprise les annonce à l'agent. */
export interface Place { cwd: string; platform?: string }

export interface ResumeTranscript {
  budget?: BudgetChoices;
  schemaVersion: 1;
  sessionId: string;
  providerSessionId: string;
  model: string;
  effort: ModelThinkingLevel;
  subagents: SubagentPolicy;
  maxDepth: 1 | 2;
  compaction?: CompactMode;
  /** Advisor choisi : « provider/id » ou « off ». Absent des sauvegardes plus anciennes. */
  advisor?: string;
  /** Dernier dossier et dernier système que l'agent connaît : un avis de reprise resté sans réponse ne compte pas. Une sauvegarde plus ancienne ne le note pas : sa lecture donne le dossier de sa session. */
  place?: Place;
  python: "python" | null;
  turns: number;
  integrity?: 1;
  requestKey?: string;
  checkpoint?: boolean;
  savedAt: string;
  messages: AgentMessage[];
  /** Empreinte du fichier `widgets.json` de la génération, quand elle en a un. */
  widgets?: { bytes: number; sha256: string };
}
/** Identité et réglages d'une session, communs aux points de reprise et aux reçus. */
export type ResumeSettings = Omit<ResumeTranscript, "messages" | "turns" | "python" | "savedAt">;
interface ResumeFiles {
  versionDirectory: string;
  snapshot: string | null;
}
/** Ce qu'un point de reprise contient, sans la session qui le porte. */
type SavedPoint = Omit<ResumeBase, "savedIn">;
export interface ResumeBase extends ResumeFiles {
  transcript: ResumeTranscript;
  /** Dossier noté par la session reprise. */
  savedIn: string;
  history: RuntimeHistory;
  skipped: string[];
  /** Commandes qui tournaient lors de la copie de Python. Elles se sont arrêtées avec la session. `null` : la sauvegarde ne le dit pas. */
  running: string[] | null;
  /** Widgets sauvegardés, relus et vérifiés ; absents si la copie manque ou ne correspond pas. */
  widgets?: unknown[];
  warning?: string;
  /** Le dernier reçu est illisible : une demande a pu être coupée sans laisser de preuve. */
  unreadableReceipt?: boolean;
  pending?: Receipt;
  interrupted?: Receipt[];
}
export interface ResumeSaveOptions { directory: string; sessionId: string; timeoutMs?: number; checkpointEvery?: number }

export const WIDGETS_RESUME_MISSING = "Widgets were not restored because the snapshot is missing or has changed.";

/** Envoi depuis le journal : vérifier la génération réellement relue, sans repli silencieux.
 * Une ancienne sauvegarde sans liste des commandes ne prouve pas que Python était au repos. */
export function readyForSend(base: ResumeBase, generation: string): boolean {
  return basename(base.versionDirectory) === generation && !!base.snapshot && !base.warning && !base.unreadableReceipt
    && !base.pending && !base.interrupted?.length && !base.transcript.checkpoint && base.running?.length === 0 && !base.skipped.length;
}

export function resumeCompaction(saved: ResumeTranscript | undefined, requested?: CompactMode): CompactMode {
  if (!saved) return requested ?? "on";
  const mode = saved.compaction ?? "off";
  if (requested && requested !== mode) throw new AgentRunError(`Resume denied. The saved setting is --compaction ${mode}.`);
  return mode;
}

export function limitResumeNames(names: string[]): string[] {
  return names.length > 64 ? [...names.slice(0, 64), `… and ${names.length - 64} more`] : names;
}

export function resumeDelegation(saved: ResumeTranscript | undefined, subagents?: SubagentPolicy, maxDepth?: 1 | 2) {
  if (saved && subagents !== undefined && subagents !== saved.subagents) {
    throw new AgentRunError(`Resume denied. The saved setting is --subagents ${saved.subagents === "enabled" ? "on" : "off"}.`);
  }
  if (saved && maxDepth !== undefined && maxDepth !== saved.maxDepth) {
    throw new AgentRunError(`Resume denied. The saved setting is --max-depth ${saved.maxDepth}.`);
  }
  return { subagents: saved?.subagents ?? subagents ?? "enabled", maxDepth: saved?.maxDepth ?? maxDepth ?? 2 } as const;
}

const versionName = /^[1-9]\d*$/;
const pointerName = "current.json";
const manifestName = "manifest.json";
const stateName = "state.bin";
const widgetsName = "widgets.json";

function readJson(path: string, name: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  }
  catch { throw new AgentRunError(`Cannot resume. ${name} is unreadable.`); }
}

function readSessionIdentity(directory: string, id: string): Record<string, unknown> & { cwd: string } {
  privateEntry(directory, true);
  const path = join(directory, "session.json");
  privateEntry(path, false);
  const identity = readJson(path, "session.json");
  if (identity?.schemaVersion !== 1 || identity.sessionId !== id || typeof identity.cwd !== "string"
    || typeof identity.pid !== "number" || !Number.isSafeInteger(identity.pid) || identity.pid <= 0
    || (identity.relocatedFrom !== undefined && typeof identity.relocatedFrom !== "string")) {
    throw new AgentRunError("Cannot resume. Invalid session.json.");
  }
  return { ...identity, cwd: identity.cwd };
}

export function readPreviousArchives(base: ResumeBase) {
  const root = resolve(base.versionDirectory, "../../..");
  const archives: ArchiveReader[] = [], seen = new Set<string>();
  let unavailable = false;
  let next: unknown = base.transcript.sessionId;
  let cwd: unknown;
  while (next !== undefined) {
    if (typeof next !== "string" || !SESSION_ID_PATTERN.test(next) || seen.has(next)) { unavailable = true; break; }
    const id = next, directory = join(root, id);
    seen.add(id);
    try {
      privateEntry(root, true);
      const identity = readSessionIdentity(directory, id);
      cwd ??= identity.cwd;
      if (identity.cwd !== cwd) throw new Error(COMPACTION_ARCHIVE_MISSING);
      next = identity.resumedFrom;
      cwd = sourceFolder(identity);
    } catch { unavailable = true; break; }
    try {
      const archive = join(directory, "compaction"), owner = join(archive, "owner.json");
      privateEntry(archive, true);
      privateEntry(join(archive, "records"), true);
      privateEntry(owner, false);
      const row = readJson(owner, "owner.json");
      if (row?.schemaVersion !== 1 || typeof row.sessionId !== "string" || !SESSION_ID_PATTERN.test(row.sessionId)) {
        throw new Error(COMPACTION_ARCHIVE_MISSING);
      }
      const source = new ArchiveReader(archive, row.sessionId, (path, isDirectory) => {
        privateEntry(root, true);
        privateEntry(directory, true);
        if (!privateEntry(path, isDirectory, true)) throw new Error(COMPACTION_ARCHIVE_MISSING);
      });
      const active = join(archive, "active.json");
      if (privateEntry(active, false, true)) {
        const pointer = readJson(active, "active.json");
        if (pointer?.schemaVersion !== 1 || pointer.mode !== "standard" || source.read(pointer.ref as SourceRef).kind !== "summary") {
          throw new Error(COMPACTION_ARCHIVE_MISSING);
        }
      }
      archives.push(source);
    } catch { unavailable = true; }
  }
  return { archives, unavailable };
}

function currentVersion(directory: string, pointerFile = pointerName): string | undefined {
  const path = join(directory, pointerFile);
  if (!privateEntry(path, false, true)) return;
  const pointer = readJson(path, pointerName);
  if (typeof pointer?.version !== "string" || !versionName.test(pointer.version) || !Number.isSafeInteger(Number(pointer.version))) {
    throw new AgentRunError("Cannot resume. Invalid current.json pointer.");
  }
  return pointer.version;
}

function readWidgetMarker(value: unknown): ResumeTranscript["widgets"] | undefined {
  if (value === undefined) return;
  const marker = value as { bytes?: unknown; sha256?: unknown } | null;
  if (!marker || typeof marker !== "object" || Array.isArray(value)
    || typeof marker.bytes !== "number" || !Number.isSafeInteger(marker.bytes) || marker.bytes < 0
    || typeof marker.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(marker.sha256)) {
    throw new AgentRunError("Cannot resume. Invalid transcript.json.");
  }
  return { bytes: marker.bytes, sha256: marker.sha256 };
}

function isPlace(value: unknown): value is Place {
  const place = value as Partial<Place> | null;
  return !!place && typeof place === "object" && typeof place.cwd === "string" && (place.platform === undefined || typeof place.platform === "string");
}

function readTranscript(row: Record<string, unknown> | null, id: string, subagents: unknown): ResumeTranscript {
  if (row?.schemaVersion !== 1) throw new AgentRunError("Cannot resume. Unknown transcript.json version.");
  if (row.sessionId !== id || typeof row.providerSessionId !== "string" || !row.providerSessionId
    || typeof row.model !== "string" || !/^[^/]+\/.+$/.test(row.model) || !EFFORT_LEVELS.includes(row.effort as ModelThinkingLevel)
    || (row.subagents !== undefined && row.subagents !== "enabled" && row.subagents !== "disabled")
    || (row.maxDepth !== undefined && row.maxDepth !== 1 && row.maxDepth !== 2)
    || (row.compaction !== undefined && row.compaction !== "on" && row.compaction !== "off")
    || (row.budget !== undefined && !validChoices(row.budget))
    || (row.advisor !== undefined && typeof row.advisor !== "string")
    || (row.place !== undefined && !isPlace(row.place))
    || (row.python !== undefined && row.python !== null && row.python !== "python")
    || typeof row.turns !== "number" || !Number.isSafeInteger(row.turns) || row.turns < 1
    || typeof row.savedAt !== "string" || !Number.isFinite(Date.parse(row.savedAt))
    || !Array.isArray(row.messages) || !row.messages.every((message: AgentMessage | null) => message
      && ["system", "user", "assistant", "toolResult"].includes(message.role)
      && (typeof message.content === "string" || Array.isArray(message.content)))) {
    throw new AgentRunError("Cannot resume. Invalid transcript.json.");
  }
  const widgets = readWidgetMarker(row.widgets);
  return { subagents: subagents === "disabled" ? "disabled" : "enabled", maxDepth: 2, python: "python", compaction: "off", ...row,
    ...(widgets ? { widgets } : {}) } as ResumeTranscript;
}

function manifest(directory: string): { saved: number; skipped: string[]; running: string[] | null } {
  const path = join(directory, manifestName);
  privateEntry(path, false);
  const row = readJson(path, manifestName);
  if (row?.version !== 1 || !Array.isArray(row.savedNames) || !Array.isArray(row.skipped)
    || !row.skipped.every((entry: { name?: unknown } | null) => typeof entry?.name === "string")) {
    throw new AgentRunError("Cannot resume. Invalid Python manifest.");
  }
  // Absent des sauvegardes plus anciennes.
  const running = Array.isArray(row.running) ? row.running.filter(command => typeof command === "string") : null;
  return { saved: row.savedNames.length, skipped: row.skipped.map((entry: { name: string }) => entry.name), running };
}

/** La session tourne encore dans un autre moteur. */
export class SessionOpen extends AgentRunError {
  readonly id: string;
  constructor(id: string) { super(`Session ${id} is still active. Close it before resuming.`); this.id = id; }
}

async function checkInactive(root: string, directory: string, id: string): Promise<void> {
  privateEntry(join(directory, "events.jsonl"), false);
  privateEntry(join(directory, "presence.json"), false, true);
  let status: Awaited<ReturnType<typeof inspectSession>>["status"];
  try { ({ status } = await inspectSession(root, id, { tail: 0, protectLiveProcess: true })); }
  catch { throw new AgentRunError("Cannot resume. The session log is unreadable."); }
  if (status === "active") throw new SessionOpen(id);
}

function readHistory(path: string): RuntimeHistory {
  privateEntry(path, false);
  const history = readJson(path, "history.json");
  if (typeof history?.sequence !== "number" || !Number.isSafeInteger(history.sequence) || history.sequence < 0 || !Array.isArray(history.outputs)
    || !history.outputs.every((row: unknown) => Array.isArray(row) && typeof row[0] === "string" && row[1] && typeof row[1] === "object")) {
    throw new AgentRunError("Cannot resume. Invalid history.json.");
  }
  return { sequence: history.sequence, outputs: history.outputs };
}

function checkPython(snapshot: string): void {
  privateEntry(snapshot, true);
  privateEntry(join(snapshot, stateName), false);
  privateEntry(join(snapshot, manifestName), false);
}

export function checkResumeFiles({ versionDirectory, snapshot }: ResumeFiles): void {
  const resume = dirname(versionDirectory), directory = dirname(resume);
  for (const path of [dirname(directory), directory, resume, versionDirectory]) privateEntry(path, true);
  privateEntry(join(directory, "session.json"), false);
  privateEntry(join(directory, "events.jsonl"), false);
  privateEntry(join(directory, "presence.json"), false, true);
  privateEntry(join(resume, pointerName), false, true);
  privateEntry(join(versionDirectory, "transcript.json"), false);
  privateEntry(join(versionDirectory, "history.json"), false);
  if (snapshot) checkPython(snapshot);
  const row = readJson(join(versionDirectory, "transcript.json"), "transcript.json");
  if (row?.integrity || privateEntry(join(versionDirectory, "integrity.json"), false, true)) verify(versionDirectory, snapshot, !snapshot && row?.python === "python");
}

function fingerprint(path: string) {
  const fd = openSync(path, "r"), hash = createHash("sha256"), buffer = Buffer.allocUnsafe(128 * 1024);
  let bytes = 0;
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      bytes += n;
      hash.update(buffer.subarray(0, n));
    }
  } finally { closeSync(fd); }
  return { bytes, sha256: hash.digest("hex") };
}

function integrityFiles(directory: string, snapshot: string | null) {
  const names = ["transcript.json", "history.json", ...(snapshot ? ["python/state.bin", "python/manifest.json"] : [])];
  return Object.fromEntries(names.map(name => [name, fingerprint(join(directory, name))]));
}

function verify(directory: string, snapshot: string | null, textOnly = false) {
  const path = join(directory, "integrity.json");
  privateEntry(path, false);
  const row = readJson(path, "integrity.json");
  const files = row?.files as Record<string, unknown> | undefined;
  const expected = textOnly ? { "transcript.json": files?.["transcript.json"], "history.json": files?.["history.json"] } : files;
  if (row?.schemaVersion !== 1 || row.generation !== basename(directory)
    || JSON.stringify(expected) !== JSON.stringify(integrityFiles(directory, snapshot))) {
    throw new AgentRunError("Invalid snapshot digest.");
  }
}

function readGeneration(resume: string, version: string, id: string, subagents: unknown, textOnly = false): SavedPoint {
  const versionDirectory = join(resume, version);
  privateEntry(versionDirectory, true);
  const path = join(versionDirectory, "transcript.json");
  privateEntry(path, false);
  const transcript = readTranscript(readJson(path, "transcript.json"), id, subagents);
  const history = readHistory(join(versionDirectory, "history.json"));
  const snapshot = transcript.python === null ? null : join(versionDirectory, "python");
  if (textOnly && snapshot) {
    verify(versionDirectory, null, true);
    return { transcript: { ...transcript, python: null }, history, versionDirectory, snapshot: null, skipped: [], running: null,
      warning: "Python snapshot damaged. Only the verified conversation and history were restored." };
  }
  const widgets = snapshot ? readWidgets(versionDirectory, transcript.widgets) : {};
  const widgetFields = { ...(widgets.widgets ? { widgets: widgets.widgets } : {}), ...(widgets.warning ? { warning: widgets.warning } : {}) };
  let skipped: string[] = [], running: string[] | null = null;
  if (snapshot) {
    checkPython(snapshot);
    ({ skipped, running } = manifest(snapshot));
  }
  if (transcript.integrity || privateEntry(join(versionDirectory, "integrity.json"), false, true)) verify(versionDirectory, snapshot);
  return { transcript, history, versionDirectory, snapshot, skipped, running, ...widgetFields };
}

function readWidgets(directory: string, marker: ResumeTranscript["widgets"]): { widgets?: unknown[]; warning?: string } {
  if (!marker) return {};
  const path = join(directory, widgetsName);
  try {
    if (!privateEntry(path, false, true)) return { warning: WIDGETS_RESUME_MISSING };
    if (lstatSync(path).size !== marker.bytes) return { warning: WIDGETS_RESUME_MISSING };
    const content = readFileSync(path);
    if (content.length !== marker.bytes || createHash("sha256").update(content).digest("hex") !== marker.sha256) {
      return { warning: WIDGETS_RESUME_MISSING };
    }
    let row: Record<string, unknown> | null;
    try {
      const value: unknown = JSON.parse(content.toString("utf8"));
      row = value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch { return { warning: WIDGETS_RESUME_MISSING }; }
    if (row?.schemaVersion !== 1 || !Array.isArray(row.widgets)) return { warning: WIDGETS_RESUME_MISSING };
    return { widgets: row.widgets };
  } catch (error) {
    if (error instanceof UnsafeEntry) throw error;
    return { warning: WIDGETS_RESUME_MISSING };
  }
}

function completeCopy(base: SavedPoint) {
  return base.snapshot !== null && base.skipped.length === 0;
}

/** Générations présentes, de la plus récente à la plus ancienne. */
const versions = (resume: string) => readdirSync(resume).filter(name => versionName.test(name)).sort((a, b) => Number(b) - Number(a));
/** Celles qui contiennent Python : une copie refusée ne laisse pas de dossier `python`. */
const pythonVersions = (resume: string) => versions(resume).filter(version => existsSync(join(resume, version, "python")));

/** `--resume ID@complete` veut une copie sans omission, `--resume ID@python` la plus récente qui contient Python. */
type Wanted = "complete" | "python" | undefined;

function generation(resume: string, id: string, subagents: unknown, wanted: Wanted, receipt?: Receipt): SavedPoint {
  let error: unknown, text: SavedPoint | undefined;
  if (wanted === "python") {
    for (const version of pythonVersions(resume)) try {
      const base = readGeneration(resume, version, id, subagents);
      if (!base.snapshot) continue;
      if (version !== versions(resume)[0]) base.warning = [base.warning, "Resuming from an earlier generation. Check the effects of more recent actions before retrying."].filter(Boolean).join(" ");
      return base;
    } catch (cause) { if (cause instanceof UnsafeEntry) throw cause; error ??= cause; }
    throw error ?? new AgentRunError("No saved generation of this session contains Python variables.");
  }
  const older = `To access an earlier generation, use --resume ${id}@python.`;
  const seen = new Set<string>();
  for (const pointer of [pointerName, "receipt", "previous.json"]) {
    let version: string | undefined;
    try {
      version = pointer === "receipt" ? receipt?.generation : currentVersion(resume, pointer);
      if (!version || seen.has(version)) continue;
      if (typeof version !== "string" || !versionName.test(version)) throw new AgentRunError("Invalid resume generation.");
      seen.add(version);
      const base = readGeneration(resume, version, id, subagents);
      if (pointer === "receipt" && base.transcript.requestKey !== receipt?.key) continue;
      if (wanted && !completeCopy(base)) continue;
      const addWarning = (message: string) => { base.warning = base.warning ? `${base.warning} ${message}` : message; };
      if (pointer === "receipt") addWarning("Pointer unavailable. Recovered the verified generation from the receipt.");
      else if (pointer !== pointerName) addWarning("Resuming from the previous complete generation. Check the effects of more recent actions before retrying.");
      else if (!base.snapshot && pythonVersions(resume).length) addWarning(`Latest Python snapshot missing. ${older}`);
      return base;
    } catch (cause) {
      if (cause instanceof UnsafeEntry) throw cause;
      error ??= cause;
      if (version && seen.has(version) && !wanted && !text) {
        try {
          const candidate = readGeneration(resume, version, id, subagents, true);
          if (pointer !== "receipt" || candidate.transcript.requestKey === receipt?.key) text = candidate;
        } catch (fallback) { if (fallback instanceof UnsafeEntry) throw fallback; }
      }
    }
  }
  const hint = !wanted && pythonVersions(resume).some(version => !seen.has(version)) ? ` ${older}` : "";
  if (text) return { ...text, warning: text.warning + hint };
  if (hint && error instanceof Error) throw new AgentRunError(error.message + hint, { cause: error });
  throw error ?? new AgentRunError(`${NOTHING_SAVED}.`);
}

/** Début du refus quand une session n'a jamais fini un tour. */
export const NOTHING_SAVED = "No saved session found to resume";
/** `here` poursuit dans `cwd` une session enregistrée dans un autre dossier, par exemple après un déplacement du projet. */
export async function loadResume(root: string, cwd: string, prefix?: string, onSkipped?: (id: string, reason: string) => void, here = false): Promise<ResumeBase> {
  cwd = resolve(cwd);
  const wanted = /@(complete|python)$/.exec(prefix ?? "")?.[1] as Wanted;
  const id = prefix?.replace(/@(complete|python)$/, "").toLowerCase();
  const ids = privateEntry(root, true, true) ? readdirSync(root).filter(name => SESSION_ID_PATTERN.test(name)) : [];
  const matches = id === undefined ? ids : ids.filter(name => name.startsWith(id));
  if (id !== undefined && (!id || matches.length === 0)) throw new AgentRunError("Unknown session ID.");
  if (id !== undefined && matches.length > 1) throw new AgentRunError("Ambiguous session ID. Use a longer prefix.");
  let selected: ResumeBase | undefined, selectedTime = -Infinity;
  const invalid: { id: string; time: number; error: unknown }[] = [];
  let elsewhere: { id: string; time: number; cwd: string } | undefined;
  for (const match of matches.sort()) {
    const directory = join(root, match);
    let time = -Infinity;
    const resume = join(directory, "resume");
    let entry: ReturnType<typeof lstatSync>;
    try {
      // Daté avant tout contrôle : une sauvegarde plus récente refusée pour ses droits doit être signalée.
      entry = lstatSync(resume, { throwIfNoEntry: false });
      if (entry) {
        time = entry.mtimeMs;
        // Si le transcript est illisible, la date du pointeur date la publication.
        if (entry.isDirectory()) time = lstatSync(join(resume, pointerName), { throwIfNoEntry: false })?.mtimeMs ?? time;
      }
    } catch { entry = undefined; }
    try {
      const identity = readSessionIdentity(directory, match);
      if (identity.cwd !== cwd && !(here && id !== undefined)) {
        if (id !== undefined) throw new AgentRunError(`Resume denied. Run the command again in ${identity.cwd}. If the project moved, add --here to continue the session in this folder.`);
        // Une session coupée avant sa première sauvegarde se reprend aussi : son reçu la date.
        if (!entry) try { time = Date.parse(latestReceipt(directory)?.acceptedAt ?? "") || time; } catch { /* Session d'un autre dossier : illisible, elle ne se propose pas. */ }
        if (time > (elsewhere?.time ?? -Infinity)) elsewhere = { id: match, time, cwd: identity.cwd };
        continue;
      }
      if (id !== undefined) await checkInactive(root, directory, match);
      let row: Receipt | undefined, unreadableReceipt = false;
      try { row = latestReceipt(directory); }
      catch (error) {
        if (error instanceof UnsafeEntry || !entry) throw error;
        unreadableReceipt = true;
      }
      if (entry) privateEntry(resume, true);
      let base: SavedPoint;
      if (entry && (row?.generation || privateEntry(join(resume, pointerName), false, true) || privateEntry(join(resume, "previous.json"), false, true))) {
        base = generation(resume, match, identity.subagents, wanted, row);
        if (unreadableReceipt) Object.assign(base, { unreadableReceipt, warning: [base.warning, "Latest receipt unreadable. Check recent actions before continuing."].filter(Boolean).join(" ") });
      } else {
        if (!row || wanted) continue;
        // Crash après l'accusé, avant la première publication. La session source demeure immuable.
        let prior: SavedPoint | undefined;
        if (row.origin) {
          const { sessionId: source, version } = row.origin;
          if (!SESSION_ID_PATTERN.test(source) || !versionName.test(version)) throw new AgentRunError("Invalid resume source.");
          let parent = identity;
          const seen = new Set<string>();
          do {
            const ancestor = parent.resumedFrom;
            if (typeof ancestor !== "string" || !SESSION_ID_PATTERN.test(ancestor) || seen.has(ancestor)) throw new AgentRunError("Source belongs to a different session lineage.");
            seen.add(ancestor);
            const folder = sourceFolder(parent);
            parent = readSessionIdentity(join(root, ancestor), ancestor);
            if (parent.cwd !== folder) throw new AgentRunError("Incompatible resume directory.");
          } while (parent.sessionId !== source);
          const origin = join(root, source, "resume");
          privateEntry(origin, true);
          prior = readGeneration(origin, version, source, parent.subagents, row.origin.textOnly);
          prior.transcript.place ??= { cwd: parent.cwd };
        }
        const messages = [...(prior?.transcript.messages ?? [])];
        const transcript = readTranscript({ ...row.settings, turns: row.turn, savedAt: row.acceptedAt,
          ...(prior?.snapshot && prior.widgets && prior.transcript.widgets ? { widgets: prior.transcript.widgets } : {}),
          ...(prior ? { place: prior.transcript.place } : {}), requestKey: prior?.transcript.requestKey, checkpoint: prior?.transcript.checkpoint, messages, python: prior?.snapshot ? "python" : null }, match, identity.subagents);
        base = { transcript, snapshot: prior?.snapshot ?? null, skipped: prior?.skipped ?? [], running: prior?.running ?? null,
          ...(prior?.snapshot && prior?.widgets ? { widgets: prior.widgets } : {}),
          history: prior?.history ?? { sequence: 0, outputs: [] }, versionDirectory: prior?.versionDirectory ?? join(resume, "0") };
      }
      if (row && (!row.generation || row.turn > base.transcript.turns || base.transcript.checkpoint
        || row.operations.some(operation => operation.state === "unknown"))) {
        const through = base.transcript.requestKey;
        // Un événement resté sans réponse n'a rien produit : il attend dans la boîte, il n'y a rien à vérifier.
        const earlier = [...priorRequests(directory, row, through).filter(r => r.key !== through || base.transcript.checkpoint
          || r.operations.some(op => op.state === "unknown")), row].filter(r => !r.unanswered);
        const pending = earlier.pop();
        if (pending) {
          base.pending = pending;
          for (const request of earlier) {
            if (request.key !== through) base.transcript.messages.push({ role: "user", timestamp: request.source ? 0 : Date.parse(request.acceptedAt), content: request.prompt });
          }
          base.interrupted = earlier;
          const unknown = [...earlier, pending].reduce((n, r) => n + r.operations.filter(op => op.state === "unknown").length, 0);
          const note = pending.result ? "Result recorded. Check the latest snapshot and side effects before continuing."
            : "Request interrupted. Check existing side effects before continuing. No automatic replay.";
          base.warning = [base.warning, note, earlier.length ? `Earlier requests to check: ${earlier.length}.` : "", unknown ? `Cells with unknown outcomes: ${unknown}.` : ""].filter(Boolean).join(" ");
        }
      }
      time = Math.max(Date.parse(base.transcript.savedAt), Date.parse(row?.acceptedAt ?? "") || 0);
      privateEntry(join(directory, "events.jsonl"), false);
      privateEntry(join(directory, "presence.json"), false, true);
      if (!selected || time > selectedTime) {
        base.transcript.place ??= { cwd: identity.cwd };
        selected = { ...base, savedIn: identity.cwd };
        selectedTime = time;
      }
    } catch (error) {
      if (id !== undefined) throw error;
      invalid.push({ id: match, time, error });
    }
  }
  invalid.sort((a, b) => b.time - a.time);
  if (!selected) {
    if (invalid.length) throw invalid[0]!.error;
    if (elsewhere) {
      const short = elsewhere.id.slice(0, 8);
      throw new AgentRunError(`${NOTHING_SAVED} in this folder. The latest one, ${short}, was saved in ${elsewhere.cwd}. If the project moved, use --resume ${short} --here.`);
    }
    throw new AgentRunError(`${NOTHING_SAVED}.`);
  }
  const moved = movedWarning(join(root, selected.transcript.sessionId));
  if (moved) selected.warning = [moved, selected.warning].filter(Boolean).join(" ");
  if (id === undefined) {
    const { sessionId, savedAt } = selected.transcript;
    await checkInactive(root, join(root, sessionId), sessionId);
    for (const { id, time, error } of invalid) {
      if (time >= Date.parse(savedAt)) onSkipped?.(id.slice(0, 8), error instanceof Error ? error.message : "Unreadable snapshot.");
    }
  }
  return selected;
}

/** Garde la génération publiée, le secours complet et la dernière qui contient Python. */
async function cleanVersions(directory: string, version: string, backup?: string): Promise<void> {
  const entries = await readdir(directory), kept = [version, backup, pythonVersions(directory)[0]];
  await Promise.all(entries.filter(name => !kept.includes(name) && (versionName.test(name) || /^current-[a-f0-9-]+\.tmp$/.test(name)))
    .map(name => rm(join(directory, name), { recursive: true, force: true })));
}

async function syncEntry(path: string): Promise<void> {
  // FlushFileBuffers exige un accès en écriture et ne s'applique pas aux dossiers.
  // Les pointeurs Windows sont publiés en write-through, après vidage de tous les fichiers.
  const windows = process.platform === "win32";
  if (windows && (await stat(path)).isDirectory()) return;
  const file = await open(path, windows ? "r+" : "r");
  try { await file.sync(); }
  finally { await file.close(); }
}

async function writeJson(path: string, data: unknown, flush = false): Promise<number> {
  const json = JSON.stringify(data) + "\n";
  await writeFile(path, json, { mode: 0o600, flag: "wx", flush });
  return Buffer.byteLength(json);
}

/** Pointeur complet sur disque avant de prendre son nom. Le renommage n'est durable qu'après la synchronisation du dossier. */
async function writePointer(resume: string, name: string, version: string): Promise<number> {
  const pending = join(resume, `current-${randomUUID()}.tmp`);
  const bytes = await writeJson(pending, { version }, true);
  if (process.platform === "win32") windowsMove(pending, join(resume, name), true);
  else await rename(pending, join(resume, name));
  return bytes;
}

export type ResumeContent =
  | { history: RuntimeHistory; snapshot: (dir: string) => Promise<unknown[] | { widgets?: unknown[] } | void>; widgets?: unknown[];
    requireSnapshot?: boolean }
  | { reuse: ResumeFiles & { transcript?: Pick<ResumeTranscript, "widgets"> } };

function widgetsFromSnapshot(value: unknown, fallback: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && Array.isArray((value as { widgets?: unknown }).widgets)) {
    return (value as { widgets: unknown[] }).widgets;
  }
  return Array.isArray(fallback) ? fallback : undefined;
}

async function writeWidgets(path: string, widgets: unknown[]): Promise<{ bytes: number; sha256: string }> {
  const json = JSON.stringify({ schemaVersion: 1, widgets }) + "\n";
  const bytes = Buffer.from(json, "utf8");
  await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/**
 * Écrit une génération entière, la vide sur disque d'un bloc, puis seulement déplace le pointeur. L'ancienne génération et le
 * secours restent en place jusqu'à ce que le pointeur soit durable : une coupure laisse toujours un point complet.
 */
export async function writeResume(directory: string, metadata: Omit<ResumeTranscript, "savedAt" | "python" | "widgets">, content: ResumeContent) {
  privateEntry(directory, true);
  const resume = join(directory, "resume");
  try { await mkdir(resume, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  privateEntry(resume, true);
  const previous = currentVersion(resume);
  if (previous === undefined) await syncEntry(directory);
  let backup = currentVersion(resume, "previous.json");
  if (previous) {
    try {
      const prior = readGeneration(resume, previous, metadata.sessionId, metadata.subagents);
      if (completeCopy(prior)) backup = previous;
    } catch (error) {
      if (error instanceof UnsafeEntry) throw error;
      // Une génération endommagée ne remplace jamais le dernier secours.
    }
  }
  const version = String(Math.max(Number(previous ?? 0), Number(backup ?? 0)) + 1);
  const next = join(resume, version);
  const python = join(next, "python"), history = join(next, "history.json");
  await rm(next, { recursive: true, force: true });
  await mkdir(next, { mode: 0o700 });
  const reuse = "reuse" in content ? content.reuse : undefined;
  const sourceSnapshot = reuse?.snapshot;
  let snapshot: string | null = null, saved = 0, skipped: string[] = [], pythonFailure: string | undefined;
  let capturedWidgets: unknown[] | undefined;
  let bytes = 0;
  if (reuse) checkResumeFiles(reuse);
  if (!reuse || sourceSnapshot) {
    try {
      await mkdir(python, { mode: 0o700 });
      if ("snapshot" in content) capturedWidgets = widgetsFromSnapshot(await content.snapshot(python), content.widgets);
      else if (sourceSnapshot) {
        for (const name of [stateName, manifestName]) await copyFile(join(sourceSnapshot, name), join(python, name), constants.COPYFILE_EXCL);
      }
      checkPython(python);
      const statePath = join(python, stateName), manifestPath = join(python, manifestName);
      const counts = manifest(python);
      bytes += (await stat(statePath)).size + (await stat(manifestPath)).size;
      ({ saved, skipped } = counts);
      snapshot = python;
    } catch (error) {
      if (reuse) throw error;
      if ("snapshot" in content && content.requireSnapshot) {
        await rm(next, { recursive: true, force: true });
        throw error;
      }
      pythonFailure = error instanceof Error ? error.message : "Python snapshot failed.";
      await rm(python, { recursive: true, force: true });
    }
  }
  if ("history" in content) bytes += await writeJson(history, content.history);
  else {
    await copyFile(join(content.reuse.versionDirectory, "history.json"), history, constants.COPYFILE_EXCL);
    bytes += (await stat(history)).size;
  }
  let widgetMarker: ResumeTranscript["widgets"];
  if (reuse) {
    if (sourceSnapshot) {
      const marker = reuse.transcript?.widgets;
      if (marker) {
        const source = join(reuse.versionDirectory, widgetsName);
        if (privateEntry(source, false, true)) {
          const measured = fingerprint(source);
          if (measured.bytes === marker.bytes && measured.sha256 === marker.sha256) {
            await copyFile(source, join(next, widgetsName), constants.COPYFILE_EXCL);
            widgetMarker = marker;
            bytes += measured.bytes;
          }
        }
      }
    }
  } else if (snapshot && capturedWidgets?.length) {
    widgetMarker = await writeWidgets(join(next, widgetsName), capturedWidgets);
    bytes += widgetMarker.bytes;
  }
  const transcript: ResumeTranscript = { ...metadata, ...(widgetMarker ? { widgets: widgetMarker } : {}), integrity: 1,
    python: snapshot ? "python" : null, savedAt: new Date().toISOString() };
  bytes += await writeJson(join(next, "transcript.json"), transcript);
  bytes += await writeJson(join(next, "integrity.json"), { schemaVersion: 1, generation: version,
    runtime: process.version, files: integrityFiles(next, snapshot) });
  const files = [history, join(next, "transcript.json"), join(next, "integrity.json"), ...(widgetMarker ? [join(next, widgetsName)] : []),
    ...(snapshot ? [join(python, stateName), join(python, manifestName), python] : []), next];
  await Promise.all(files.map(syncEntry));
  if (backup) await writePointer(resume, "previous.json", backup);
  const pointerBytes = await writePointer(resume, pointerName, version);
  await syncEntry(resume);
  await cleanVersions(resume, version, backup).catch(() => { /* Retenter à la prochaine sauvegarde. */ });
  return { versionDirectory: next, snapshot, transcript, saved, skipped, pythonFailure, bytes: bytes + pointerBytes };
}

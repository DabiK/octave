import lockfile from "proper-lockfile";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { projectScopes } from "../agent-resources.ts";
import { AgentRunError } from "../agent-run.ts";
import { DEFAULT_QUOTA_RESERVE } from "./quota.ts";
import { boards, type Board } from "./arena.ts";

export interface Skill {
  description: string;
  board?: Board;
  minimum: number;
  image?: boolean;
}
export interface Profile {
  disabled?: boolean;
  arena?: string;
  scores?: Record<string, number>;
}
export interface RoutingConfig {
  enabled?: boolean;
  learning?: boolean;
  exploration?: number;
  quotaReservePercent?: number;
  sync?: boolean;
  decisionModel?: string;
  minConfidence?: number;
  allow?: string[];
  skills?: Record<string, Partial<Skill> | null>;
  models?: Record<string, Profile>;
  // Only the user's file can grant permission to send a mission to another provider.
  crossProvider?: boolean;
}
export const defaults: Record<string, Skill> = {
  extraction: {
    description: "Extract, count, inventory or group text records without diagnosis.",
    board: "work",
    minimum: 35,
  },
  coding: { description: "Implement a specified change or fix, write tests or refactor code.", board: "code", minimum: 60 },
  reasoning: {
    description: "Investigate ambiguous causes, design architecture or reconcile conflicting evidence.",
    board: "code",
    minimum: 70,
  },
  research: { description: "Look up, compare and synthesize evidence in documents.", board: "work", minimum: 50 },
  review: { description: "Review a patch or locate defects without changing code.", board: "code", minimum: 60 },
  tools: { description: "Run commands, check builds, interact with files or exercise tools.", board: "tools", minimum: 55 },
  vision: { description: "Read an image or screenshot, including transcription.", minimum: 50, image: true },
};

const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
/** `fournisseur/modèle`. OpenRouter ajoute des variantes (`…:free`) et des alias (`~anthropic/…`). */
export const selector = (x: unknown) => typeof x === "string" && /^[\w.-]+\/[\w.:~\/-]+$/.test(x);
const score = (x: unknown): x is number => typeof x === "number" && x >= 0 && x <= 100;
const safeKey = (k: string) => /^[a-z][a-z0-9_-]{0,39}$/.test(k) && !Object.hasOwn(Object.prototype, k);
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid routing settings");
}

function merge(base: RoutingConfig, next: RoutingConfig, personal: boolean): RoutingConfig {
  check(
    object(next) &&
      Object.keys(next).every(
        (k) =>
          [
            "enabled",
            "sync",
            "learning",
            "exploration",
            "quotaReservePercent",
            "decisionModel",
            "minConfidence",
            "allow",
            "models",
            "skills",
          ].includes(k) ||
          (personal && k === "crossProvider"),
      ),
  );
  for (const flag of [next.enabled, next.learning, next.sync, next.crossProvider])
    check(flag === undefined || typeof flag === "boolean");
  if (next.quotaReservePercent !== undefined) check(score(next.quotaReservePercent));
  if (next.exploration !== undefined)
    check(typeof next.exploration === "number" && next.exploration >= 0 && next.exploration <= 1);
  if (next.minConfidence !== undefined)
    check(typeof next.minConfidence === "number" && next.minConfidence >= 0 && next.minConfidence <= 1);
  if (next.decisionModel !== undefined) check(selector(next.decisionModel));
  if (next.allow !== undefined) check(Array.isArray(next.allow) && next.allow.every(selector));
  if (next.skills !== undefined) check(object(next.skills));
  if (next.models !== undefined) check(object(next.models));
  const merged = { ...base, ...next, skills: { ...base.skills }, models: { ...base.models } };
  if (!personal) {
    // A project can narrow the user's automatic routing preferences.
    if (next.quotaReservePercent !== undefined)
      merged.quotaReservePercent = Math.max(base.quotaReservePercent ?? DEFAULT_QUOTA_RESERVE, next.quotaReservePercent);
    if (base.learning === false) merged.learning = false;
    if (base.exploration !== undefined && next.exploration !== undefined)
      merged.exploration = Math.min(base.exploration, next.exploration);
    if (base.enabled === false) merged.enabled = false;
    if (base.sync === false) merged.sync = false;
    if (base.allow && next.allow) merged.allow = next.allow.filter((id) => base.allow!.includes(id));
  }
  for (const [key, skill] of Object.entries(next.skills ?? {})) {
    check(safeKey(key));
    if (skill === null || base.skills?.[key] === null) {
      merged.skills[key] = null;
      continue;
    }
    check(object(skill) && Object.keys(skill).every((k) => ["description", "board", "minimum", "image"].includes(k)));
    const value = { ...defaults[key], ...base.skills?.[key], ...skill };
    check(
      typeof value.description === "string" &&
        value.description.trim() &&
        value.description.length < 500 &&
        score(value.minimum) &&
        (value.board === undefined || boards.includes(value.board)) &&
        (value.image === undefined || typeof value.image === "boolean"),
    );
    merged.skills[key] = value;
  }
  for (const [key, profile] of Object.entries(next.models ?? {})) {
    check(
      selector(key) && object(profile) && Object.keys(profile).every((k) => ["disabled", "arena", "scores"].includes(k)),
    );
    if (profile.disabled !== undefined) check(typeof profile.disabled === "boolean");
    if (profile.arena !== undefined) check(typeof profile.arena === "string" && profile.arena.trim());
    if (profile.scores !== undefined)
      check(object(profile.scores) && Object.entries(profile.scores).every(([k, v]) => safeKey(k) && score(v)));
    const previous = base.models?.[key];
    merged.models[key] = {
      ...previous,
      ...profile,
      ...(previous?.disabled ? { disabled: true } : {}),
      scores: { ...previous?.scores, ...(profile.scores as Record<string, number> | undefined) },
    };
  }
  return merged;
}

export function readRouting(cwd: string, home = homedir()): RoutingConfig {
  let result: RoutingConfig = {};
  const personal = join(home, ".octave", "routing.json");
  const project = join(projectScopes(cwd).scopes[0]!, ".octave", "routing.json");
  for (const file of new Set([personal, project])) {
    try {
      result = merge(result, JSON.parse(readFileSync(file, "utf8")), file === personal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new AgentRunError("Invalid or unreadable worker routing config: " + file);
    }
  }
  return result;
}

export interface WorkerFilter {
  allow: string[] | null;
  crossProvider: boolean;
}

/** Keep the raw profile so saving the picker never materializes defaults or replaces skill and model overrides. */
export function personalRouting(home = homedir()): RoutingConfig {
  const file = join(home, ".octave", "routing.json");
  try {
    const profile = JSON.parse(readFileSync(file, "utf8"));
    merge({}, profile, true);
    return profile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new AgentRunError("Invalid or unreadable worker routing config: " + file);
  }
}

export function saveWorkerFilter(filter: WorkerFilter, home = homedir(), expected?: WorkerFilter) {
  const dir = join(home, ".octave");
  // Serialize the comparison and rename across engines, including the first save.
  let release: (() => void) | undefined;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    release = lockfile.lockSync(join(dir, "routing.json"), { realpath: false, retries: 0 });
    const current = personalRouting(home);
    if (
      expected &&
      ((current.crossProvider ?? false) !== expected.crossProvider ||
        JSON.stringify(current.allow ?? null) !== JSON.stringify(expected.allow))
    )
      throw new AgentRunError("Worker settings changed elsewhere. Discard your edits and try again.");
    writeFilter(filter, home, current);
  } catch (error) {
    if (error instanceof AgentRunError) throw error;
    throw new AgentRunError("Could not save ~/.octave/routing.json.");
  } finally {
    release?.();
  }
}

function writeFilter(filter: WorkerFilter, home: string, current: RoutingConfig) {
  const dir = join(home, ".octave");
  const file = join(dir, "routing.json");
  if (filter.allow === null) delete current.allow;
  else current.allow = [...new Set(filter.allow)].sort();
  if (filter.crossProvider) current.crossProvider = true;
  else delete current.crossProvider;
  merge({}, current, true);
  const tmp = join(dir, "routing-" + randomUUID() + ".tmp");
  try {
    writeFileSync(tmp, JSON.stringify(current, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

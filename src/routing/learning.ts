import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Rating = "accepted" | "rework" | "rejected";
export interface Observation {
  id: string;
  selector: string;
  skill: string;
  level: string;
  reference: number;
  usd?: number;
  verdict?: Rating | "failed";
}
const DAY = 86_400_000;
const LIMIT = 256;
const idPattern = /^\d{13}-[a-f0-9-]{36}$/;
const validCost = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
function valid(row: Observation, skill: string) {
  return (
    row &&
    idPattern.test(row.id) &&
    row.skill === skill &&
    typeof row.selector === "string" &&
    typeof row.level === "string" &&
    validCost(row.reference) &&
    (row.usd === undefined || validCost(row.usd)) &&
    (row.verdict === undefined || ["accepted", "rework", "rejected", "failed"].includes(row.verdict))
  );
}

/** One atomically replaced record per task. Different sessions never rewrite one shared counter. */
export class RoutingHistory {
  private root?: string;
  private memory = new Map<string, Observation>();
  constructor(root?: string) {
    this.root = root;
  }
  id() {
    return Date.now() + "-" + randomUUID();
  }
  private directory(skill: string) {
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(skill)) throw Error("Invalid routing skill");
    return join(this.root!, skill);
  }
  private files(dir: string) {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json") && idPattern.test(f.slice(0, -5)))
      .sort()
      .reverse();
  }
  read(skill: string): Observation[] {
    if (!this.root)
      return Array.from(this.memory.values())
        .filter((r) => r.skill === skill)
        .slice(-LIMIT);
    const rows: Observation[] = [];
    try {
      const dir = this.directory(skill);
      for (const file of this.files(dir).slice(0, LIMIT)) {
        try {
          const row = JSON.parse(readFileSync(join(dir, file), "utf8"));
          if (valid(row, skill) && row.id + ".json" === file) rows.push(row);
        } catch {
          /* A damaged record cannot invalidate its neighbors. */
        }
      }
    } catch {
      /* Cold start or inaccessible storage. */
    }
    return rows;
  }
  write(row: Observation) {
    if (!valid(row, row.skill)) throw Error("Invalid routing observation");
    if (!this.root) {
      this.memory.set(row.id, { ...row });
      return;
    }
    const dir = this.directory(row.skill);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, randomUUID() + ".tmp");
    try {
      writeFileSync(tmp, JSON.stringify(row), { flag: "wx", mode: 0o600 });
      renameSync(tmp, join(dir, row.id + ".json"));
    } finally {
      rmSync(tmp, { force: true });
    }
    try {
      for (const f of this.files(dir).slice(LIMIT)) rmSync(join(dir, f), { force: true });
    } catch {
      /* Retry on the next update. */
    }
  }
}

interface Candidate {
  selector: string;
  level: string;
  cost: number;
  scores: Record<string, number>;
}
const age = (r: Observation, now: number) => Math.max(0, now - Number(r.id.slice(0, 13))) / DAY;
/** Smoothed cost per accepted task. Arena indices are weak starting assumptions, not measured success rates. */
export function rankWorkers<T extends Candidate>(
  candidates: T[],
  skill: string,
  rows: Observation[],
  decisionCost: number,
  exploration: number,
  random: () => number = Math.random,
  now = Date.now(),
) {
  const recent = rows.filter((r) => r.skill === skill && age(r, now) <= 180);
  // Estimate how many reference-sized calls this kind of task usually consumes, including unsuccessful runs.
  const sizes = recent.flatMap((r) => (r.usd ? [r.usd / r.reference] : [])).sort((a, b) => a - b);
  const workload = sizes.length ? sizes[Math.floor(sizes.length / 2)]! : 6;
  const ranked = candidates
    .map((c) => {
      const quality = c.scores[skill]! / 100;
      const efficiency = (c.scores.tools ?? 50) / 100;
      const priorCost = c.cost * workload * (1.5 - efficiency);
      let spend = 2 * priorCost,
        priced = 2,
        accepted = 3 * (0.2 + 0.6 * quality),
        graded = 3,
        ratings = 0;
      for (const r of recent) {
        if (r.selector !== c.selector || r.level !== c.level) continue;
        const weight = 2 ** (-age(r, now) / 30);
        if (r.usd) {
          spend += weight * r.usd;
          priced += weight;
        }
        if (r.verdict) {
          ratings++;
          graded += weight;
          if (r.verdict === "accepted") accepted += weight;
        }
      }
      const attempt = spend / priced + decisionCost;
      const success = accepted / graded;
      return { ...c, attempt, success, perSuccess: attempt / success, ratings, exploring: false };
    })
    .sort((a, b) => a.perSuccess - b.perSuccess || b.success - a.success || a.selector.localeCompare(b.selector));
  const best = ranked[0];
  if (best && best.ratings && exploration > 0 && random() < exploration) {
    const alternatives = ranked.filter((r) => r.ratings < best.ratings && r.perSuccess <= 1.25 * best.perSuccess);
    if (alternatives.length) {
      const trial = alternatives[Math.floor(random() * alternatives.length)]!;
      trial.exploring = true;
      ranked.splice(ranked.indexOf(trial), 1);
      ranked.unshift(trial);
    }
  }
  return ranked;
}

/** The first assignment owns the worker's reported spend, including nested calls. */
export class WorkerAttempt {
  private history: RoutingHistory;
  private observation: Observation;
  private settled = false;
  notified = false;
  constructor(history: RoutingHistory, selector: string, skill: string, level: string, reference: number) {
    this.history = history;
    this.observation = { id: history.id(), selector, skill, level, reference };
  }
  add(usd?: number) {
    if (!this.settled && validCost(usd)) this.observation.usd = (this.observation.usd ?? 0) + usd;
  }
  meter(stream: import("@earendil-works/pi-agent-core").StreamFn): import("@earendil-works/pi-agent-core").StreamFn {
    return (model, context, options) => {
      const events = stream(model, context, options);
      void Promise.resolve(events)
        .then((started) => started.result())
        .then((message) => this.add(message.usage.cost.total))
        .catch(() => {});
      return events;
    };
  }
  settle(status: string) {
    if (this.settled || (status !== "error" && status !== "done")) return;
    this.settled = true;
    if (status === "error") this.observation.verdict = "failed";
    try {
      this.history.write(this.observation);
    } catch {
      /* Never interrupt delivery for local storage. */
    }
  }
  get token() {
    return this.settled && !this.observation.verdict ? this.observation.id : undefined;
  }
  rate(token: unknown, rating: unknown) {
    if (
      !this.notified ||
      !this.token ||
      token !== this.token ||
      (rating !== "accepted" && rating !== "rework" && rating !== "rejected")
    )
      return false;
    const updated: Observation = { ...this.observation, verdict: rating };
    this.history.write(updated);
    this.observation = updated;
    return true;
  }
}

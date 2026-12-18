export const labels = {
  pending: "À venir", running: "En cours", paused: "En pause", done: "Terminé",
  failed: "Échec", interrupted: "Interrompu",
};
export type Status = keyof typeof labels;
export type Step = {
  id: number; kind: string; name: string; status: Status; started?: number; ended?: number | null;
  depth: number; parent?: number | null; detail?: string; patch?: string;
  stats?: { tokens: number; cells: number; calls: number } | null;
};
export type Workflow = {
  id: string; name: string; origin: "factory" | "python"; model?: string | null; started: number; status: Status;
  steps: Step[]; previous?: Step[]; truncated: boolean; pause?: boolean;
};
export type Workflows = { runs: Workflow[]; ignored: number; archived: number };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length <= 6400;
const status = (v: unknown): v is Status => text(v) && Object.hasOwn(labels, v);
const time = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 1e11;
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
function step(v: unknown) {
  return record(v) && Number.isSafeInteger(v.id) && status(v.status) && text(v.kind) && text(v.name)
    && count(v.depth) && (v.parent == null || count(v.parent))
    && (v.started === undefined || time(v.started)) && (v.ended == null || time(v.ended))
    && (v.detail === undefined || text(v.detail)) && (v.patch === undefined || text(v.patch))
    && (v.stats == null || (record(v.stats) && count(v.stats.cells) && count(v.stats.calls) && count(v.stats.tokens)));
}
function valid(v: unknown): v is Workflow {
  return record(v) && text(v.id) && text(v.name) && status(v.status) && time(v.started)
    && (v.origin === "factory" || v.origin === "python") && (v.model == null || text(v.model))
    && typeof v.truncated === "boolean" && (v.pause === undefined || typeof v.pause === "boolean")
    && Array.isArray(v.steps) && v.steps.length > 0 && v.steps.every(step)
    && (v.previous === undefined || Array.isArray(v.previous) && v.previous.every(step));
}
export function parseWorkflows(value: unknown): Workflows {
  if (!record(value) || !Array.isArray(value.runs) || !count(value.ignored)
    || (value.archived !== undefined && !count(value.archived))) throw new Error("Liste des workflows illisible.");
  const runs = value.runs.filter(valid);
  return { runs, ignored: value.ignored + value.runs.length - runs.length, archived: value.archived ?? 0 };
}

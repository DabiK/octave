import type { Status, Step, Workflow } from "../protocol/workflows.ts";
import type { AppState } from "./state.ts";

export type Call = { entry: Step; steps: Step[] };
export type Stage = { name: string; calls: Call[]; status: Status; issues: number };
export type Metric = { count: number; label: string };
export const issue = (s: Step) => s.status === "failed" || s.status === "interrupted";

export function groupStatus(steps: Step[]): Status {
  if (steps.some(s => s.status === "running")) return "running";
  return steps.find(issue)?.status ?? steps[0]!.status;
}

// Rattacher chaque descendant à son appel de premier niveau, même si les
// branches asynchrones s'entrelacent. Un retour à A après B crée une autre étape.
export function summarize(run: Workflow) {
  const root = run.steps[0]!;
  const owners = new Map<number, Call>();
  const stages: Stage[] = [];
  for (const step of run.steps.slice(1)) {
    const owner = step.parent != null ? owners.get(step.parent) : undefined;
    if (owner) {
      owner.steps.push(step);
      owners.set(step.id, owner);
      continue;
    }
    const previous = stages.at(-1);
    const first = previous?.calls[0]?.entry;
    const call = { entry: step, steps: [step] };
    if (previous && first && first.name === step.name && first.kind === step.kind &&
        first.detail === step.detail && first.parent === step.parent) previous.calls.push(call);
    else stages.push({ name: step.name, calls: [call], status: step.status, issues: 0 });
    owners.set(step.id, call);
  }
  for (const stage of stages) {
    const steps = stage.calls.flatMap(call => call.steps);
    stage.issues = steps.filter(issue).length;
    stage.status = groupStatus(steps);
  }
  // Compter les actions terminées des modèles connus. Un prédicat exécuté
  // peut avoir rendu faux, un incident traité n'est pas forcément un envoi.
  const metrics: Metric[] = [];
  function metric(fn: string, titles: string[], one: string, many: string) {
    const count = run.steps.filter(s => s.status === "done" && titles.includes(s.name) && s.detail === fn).length;
    if (count) metrics.push({ count, label: count === 1 ? one : many });
  }
  metric("review()", ["Review by criterion", "Revue par critères"], "review", "reviews");
  metric("_test()", ["Check a criterion", "Vérifier un critère"], "criterion checked", "criteria checked");
  metric("_alert()", ["Handle incident", "Traiter l’incident"], "incident handled", "incidents handled");
  const hasCounters = metrics.length > 0;
  if (!hasCounters) {
    const completed = stages.filter(s => s.status === "done").length;
    const errors = run.steps.filter(issue).length;
    if (stages.length) metrics.push({ count: completed, label: completed !== 1 ? "steps completed" : "step completed" });
    if (errors) metrics.push({ count: errors, label: errors > 1 ? "failed calls" : "failed call" });
  }
  return { root, stages, metrics, hasCounters };
}

// Le dossier est partagé entre sessions. La coïncidence temporelle donne
// uniquement du contexte de chat, jamais une preuve d'attribution du résultat.
export function turnReport(state: AppState, started: number) {
  const at = started * 1000;
  const matches = Object.values(state.cells).filter(c => !c.host && c.endedAt &&
    Date.parse(c.startedAt) <= at && at < Date.parse(c.endedAt) + 1);
  const cell = matches[0];
  if (matches.length !== 1 || cell?.agentId !== "main" || !cell.turnId || !state.results[cell.turnId]) return;
  if (state.interrupted[cell.turnId] !== undefined || state.failures[cell.turnId] !== undefined) return;
  const message = state.thread.findLast(m => m.kind === "assistant" && m.turnId === cell.turnId);
  if (message?.kind === "assistant" && message.text) return { message, cell: cell.number };
}

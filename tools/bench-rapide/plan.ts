import type { CallRow } from "./relay.ts";

export const TOOLS = ["codex", "opencode", "octave"] as const;
export type Tool = (typeof TOOLS)[number];
export const MODELS = ["gpt-6.2-sol", "gpt-6.3-astra"] as const;
export const EFFORT = "medium";
/** Tirées au sort avec la graine 20261228, dans l'ordre du tirage. */
export const TASKS = ["opa-template-string-reconstruction", "fastapi-implicit-head-options", "go-critic-doc-link-checker", "arktype-json-schema-refs-dependencies",
  "kea-atomic-signal-selectors", "optique-conditional-option-dependencies", "etree-xml-diff-patch", "textual-kitty-key-phases"] as const;

export interface Trial { task: string; model: string; tool: Tool }
export type Block = Trial[];

/** Générateur déterministe (mulberry32) : le même plan sort à chaque reprise. */
export function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Un bloc : une tâche, un modèle, les trois outils à la suite. Un arrêt au plafond laisse ainsi des comparaisons complètes. */
export function makePlan(models: readonly string[] = MODELS, tasks: readonly string[] = TASKS, seed = 20261228): Block[] {
  const next = random(seed);
  return models.flatMap(model => tasks.map(task => {
    const tools = [...TOOLS];
    for (let i = tools.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [tools[i], tools[j]] = [tools[j]!, tools[i]!]; }
    return tools.map(tool => ({ task, model, tool }));
  }));
}

/** Le dernier appel n'a pas eu de réponse complète, par la faute du réseau ou du fournisseur.
 * Un outil qui ferme lui-même l'appel, ou dont la requête est refusée pour son contenu, n'est pas coupé. */
export function endsOnCut(calls: readonly Pick<CallRow, "status" | "end">[]): boolean {
  const last = calls.at(-1);
  return !!last && (last.end === "relay_failure" || last.status >= 500 || (last.status === 200 && (!last.end || /^(?:failed|error):(?:$|server_|rate_limit|slow_down|overloaded)/.test(last.end))));
}

export type Verdict = "valid" | "no-call" | "quota" | "cut" | "ungraded";
/** Un essai compte dès sa première tentative. Seuls un arrêt avant tout appel au modèle, un refus de quota ou de débit, ou une fin sur une coupure le font rejouer. */
export function verdict(calls: { statuses: number[]; cap: boolean; cut: boolean }, graded: boolean): Verdict {
  if (calls.cap || calls.statuses.includes(429)) return "quota";
  if (!calls.statuses.some(status => status >= 200 && status < 300)) return "no-call";
  if (calls.cut) return "cut";
  return graded ? "valid" : "ungraded";
}

/** Suite d'un essai : le rejouer aussitôt, après une pause, ou passer au suivant. `stalled` compte ses départs manqués. */
export function replay(result: Verdict, attempt: number, stalled: number): "now" | "later" | "no" {
  if (result === "no-call") return stalled < 2 ? "now" : "no";
  return (result === "quota" || result === "cut") && attempt <= 3 ? "later" : "no";
}

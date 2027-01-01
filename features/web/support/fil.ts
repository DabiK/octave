// Aides de moteur du fil et du Markdown : tours clos comme ceux de la vraie session, texte écrit en direct,
// cellules suivies pas à pas et journal préparé avant l'ouverture de la page.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRunError } from "../../../src/agent-run.ts";
import { ReplImages } from "../../../src/repl-images.ts";
import type { FakeEngine, Turn } from "./fake-engine.ts";
import type { OctaveWorld } from "./world.ts";

/** Cellule Python d'un agent : son code, sa sortie ou son erreur, et un point d'attente facultatif avant sa fin. */
export interface CellSpec {
  code: string;
  agentId?: string;
  stdout?: string;
  waitInterrupted?: boolean;
  error?: { ename: string; evalue: string };
  traceback?: string[];
  /** Trace de fin dépassant 64 Kio hors de ses textes bornés : le direct n'en transmet que la taille. */
  oversized?: boolean;
  /** Noms des fichiers que la cellule montre au modèle par `repl.image`. */
  images?: string[];
  /** Nom du point d'attente : la cellule reste en cours jusqu'à `engine.open(gate)`. */
  gate?: string;
}

let counter = 0;

/** Point d'attente du texte en cours : l'agent ne finit sa réponse qu'à l'étape « l'agent finit le texte en cours ». */
export const LIVE_TEXT = "texte en cours";

/** Clôt le tour comme la vraie session (`turn_settled`) : le message suivant ouvre un nouveau tour, pas une réorientation. */
export function settleTurn(engine: FakeEngine): void {
  engine.trace({ type: "turn_settled", agentId: "main", reusable: true } as never);
}

/** Script des tours de l'agent ; le faux moteur clôt chaque tour, réussi ou en échec. */
export function playTurns(engine: FakeEngine, turn: Turn): void {
  engine.turn = turn;
}

/** Échec d'un tour tel que le moteur le rend : sa raison complète part dans le résultat, le journal n'en garde qu'un extrait. */
export function turnFailure(reason: string): Error { return new AgentRunError(reason); }

/** Images jointes par les agents de chaque moteur : la vraie préparation des aperçus, sans Python. */
const shown = new WeakMap<FakeEngine, ReplImages>();
function imagesOf(engine: FakeEngine): ReplImages {
  const images = shown.get(engine) ?? new ReplImages();
  images.enabled = true;
  shown.set(engine, images);
  return images;
}

/** Une cellule montre une image au modèle, comme `repl.image`. */
async function showImage(engine: FakeEngine, agentId: string, cellId: string, name: string): Promise<void> {
  relay(engine, agentId);
  const path = join(engine.root, name), images = imagesOf(engine);
  copyFileSync("gui/src/assets/octave-mark.png", path);
  await images.add(path, cellId, new AbortController().signal);
  images.clear(); // Comme si le modèle l'avait lue : la limite de quatre vaut pour un seul appel.
}

const writers = new WeakMap<FakeEngine, Map<string, (event: unknown) => void>>();

/** Événement Pi d'un agent remis au seul relais du direct du hub. */
function relay(engine: FakeEngine, agentId: string): (event: unknown) => void {
  const byAgent = writers.get(engine) ?? new Map<string, (event: unknown) => void>();
  writers.set(engine, byAgent);
  let emit = byAgent.get(agentId);
  if (!emit) {
    let listener: (event: unknown) => void = () => {};
    engine.hub.onAgent({ subscribe(next: (event: unknown) => void) { listener = next; return () => {}; } } as never, agentId, agentId === "main" ? { images: imagesOf(engine) } : undefined);
    emit = event => listener(event);
    byAgent.set(agentId, emit);
  }
  return emit;
}

/** Texte en cours d'écriture d'un agent : relayé en direct par le hub, jamais journalisé. */
export function writeLive(engine: FakeEngine, text: string, agentId = "main"): void {
  relay(engine, agentId)({ type: "message_update", message: { role: "assistant", content: [{ type: "text", text }] } });
}

/** Réponse libre complète : comme dans la vraie session, le journal la note, puis le direct la relaie. */
export function replyLive(engine: FakeEngine, text: string, agentId = "main"): void {
  const event = { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } };
  engine.agentEvent(event, agentId);
  relay(engine, agentId)(event);
}

/** Point d'attente de la réflexion : le message ne se termine qu'à l'étape « l'agent finit sa réflexion ». */
export const LIVE_THINKING = "réflexion en cours";

/**
 * Message d'un agent qui réfléchit puis appelle Python. Comme dans la vraie session, chaque événement va au journal
 * et au relais du direct ; le fournisseur y joint une signature de la réflexion. `title` : nom qu'il donne à son étape en finissant.
 */
export async function thinkLive(engine: FakeEngine, thought: string, agentId = "main", title?: string): Promise<void> {
  const both = (event: unknown) => { engine.agentEvent(event, agentId); relay(engine, agentId)(event); };
  const thinking = { type: "thinking", thinking: thought, thinkingSignature: "signature-de-la-réflexion" };
  both({ type: "message_start", message: { role: "assistant", content: [] } });
  both({ type: "message_update", message: { role: "assistant", content: [thinking] } });
  await engine.wait(LIVE_THINKING);
  both({ type: "message_end", message: { role: "assistant", stopReason: "toolUse",
    content: [title ? { ...thinking, thinking: `${thought}\n\n**${title}**` } : thinking, { type: "toolCall", id: "fil-appel-réflexion", name: "python_repl", arguments: {} }] } });
}

/** Dernière étape d'un travail découpé : sa cellule court jusqu'à l'étape « l'agent finit sa dernière étape ». */
export const LAST_STEP = "dernière étape";

/** Étape nommée comme chez GPT : toute la réflexion lisible du message est un titre en gras. Sans nom, le message n'en porte aucune. */
export function nameStep(engine: FakeEngine, title: string, agentId = "main"): void {
  const both = (event: unknown) => { engine.agentEvent(event, agentId); relay(engine, agentId)(event); };
  const content = title ? [{ type: "thinking", thinking: `**${title}**`, thinkingSignature: "signature-de-la-réflexion" }] : [];
  both({ type: "message_start", message: { role: "assistant", content: [] } });
  both({ type: "message_end", message: { role: "assistant", stopReason: "toolUse", content } });
}

/** Cellule écrite par un agent : début (code), attente éventuelle, activité Python, fin. */
export async function runCell(engine: FakeEngine, spec: CellSpec): Promise<void> {
  const number = ++counter, agentId = spec.agentId ?? "main";
  const cellId = `fil-cellule-${number}`, toolCallId = `fil-outil-${number}`;
  engine.agentEvent({ type: "tool_execution_start", toolCallId, toolName: "python_repl", args: { code: spec.code } }, agentId);
  engine.trace({ type: "cell_start", agentId, toolCallId, cellId, code: spec.code } as never);
  for (const name of spec.images ?? []) await showImage(engine, agentId, cellId, name);
  if (spec.gate) await engine.wait(spec.gate);
  // Le journal ne garde de la sortie que des compteurs ; le texte n'arrive à la page que par la trace de fin.
  if (spec.stdout) engine.trace({ type: "runtime_event", agentId, toolCallId, cellId, event: { event: "stdout", text: spec.stdout } } as never);
  const result = spec.error
    ? { status: "error", stdout: spec.stdout ?? "", stderr: "", result: "", error: { ...spec.error, traceback: spec.traceback ?? [] } }
    : { status: spec.waitInterrupted ? "wait_interrupted" : "ok", stdout: spec.stdout ?? "", stderr: "", result: "" };
  engine.trace({ type: "cell_end", agentId, toolCallId, cellId, result, ...(spec.oversized ? { filler: "x".repeat(70_000) } : {}) } as never);
  engine.agentEvent({ type: "tool_execution_end", toolCallId, toolName: "python_repl", isError: Boolean(spec.error) }, agentId);
}

/** Cellule d'amorçage lancée par l'hôte, hors de tout appel d'outil : le journal la note sans code. */
export function hostCell(engine: FakeEngine, agentId = "main"): void {
  const cellId = `fil-amorce-${++counter}`;
  engine.trace({ type: "cell_start", agentId, cellId } as never);
  engine.trace({ type: "cell_end", agentId, cellId, result: { status: "ok", stdout: "", stderr: "", result: "" } } as never);
}

/** Tour joué avant l'ouverture de la page : il n'existe plus que dans le journal. */
export async function pastTurn(engine: FakeEngine, prompt: string, cells: CellSpec[], answer: string): Promise<void> {
  engine.userMessage(prompt);
  for (const cell of cells) await runCell(engine, cell);
  engine.assistantMessage(answer);
  settleTurn(engine);
}

/** Pile d'erreur bien plus longue que ce que le direct transmet : 30 000 étapes puis l'erreur. */
export function hugeTraceback(name: string): string[] {
  return [...Array.from({ length: 30_000 }, (_, line) => `  File "<cellule>", line ${line + 1}, in ${name}\n`), "RecursionError: fin de la pile\n"];
}

/** Cellules préparées par les étapes « sa cellule … » pour le tour de l'agent du scénario. */
const plans = new WeakMap<OctaveWorld, CellSpec[]>();
export function cellPlan(world: OctaveWorld): CellSpec[] {
  let plan = plans.get(world);
  if (!plan) { plan = []; plans.set(world, plan); }
  return plan;
}

/** Le modèle est simulé. Le clic commande le vrai runtime, via le protocole du hub. */
export function backgroundTurn(engine: FakeEngine, gate: string, image?: string) {
  let runtime: import("../../../src/python-runtime.ts").PythonRuntime | undefined;
  engine.bind({ background: (agentId: string, cellId: string) =>
    agentId === "main" && !!runtime?.background(cellId) });
  playTurns(engine, async () => {
    const { PythonRuntime } = await import("../../../src/python-runtime.ts");
    const { pythonReplTool } = await import("../../../src/repl-tool.ts");
    const toolCallId = "compute", agentId = "main", toolName = "python_repl";
    const code = "import asyncio\ngate = asyncio.Event()\nawait gate.wait()\nprint(6 * 7)";
    const opened = engine.wait(gate);
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    runtime = await PythonRuntime.start(undefined, undefined, undefined, event => {
      engine.trace({ ...event, agentId, toolCallId });
      if (event.type === "cell_start" && image) void showImage(engine, agentId, event.cellId, image);
      if (event.type === "cell_end") finish();
    });
    try {
      engine.agentEvent({ type: "tool_execution_start", toolCallId, toolName, args: { code } });
      const result = await pythonReplTool(runtime).execute(toolCallId, { code });
      engine.agentEvent({ type: "tool_execution_end", toolCallId, toolName, result, isError: false });
      await opened;
      const end = await runtime.execute("gate.set()", undefined, { internal: true });
      if (end.status !== "ok") throw turnFailure("Wait failed.");
      await finished;
      return "Fini.";
    } finally { await runtime.close(); }
  });
}

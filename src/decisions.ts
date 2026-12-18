import type { ClassifierAnswer, ClassifierQuestion, ClassifierResult, JsonObject } from "@earendil-works/pi-ai";
import { AgentRunError } from "./agent-run.ts";
import { DEFAULT_DECISION_MODEL } from "./models.ts";
import type { ModelAccess } from "./models.ts";
import type { ReplObserver } from "./repl-tool.ts";

/**
 * Requêtes `decide.*` du Python : un appel à un modèle de décision, sans agent ni transcript.
 * Ouvertes au principal, aux workers et aux branches, avec ou sans sous-agents : aucune ne crée d'agent.
 * Seul un enfant lancé avec authorize= en est privé (voir `runChild`) : l'appel part de l'hôte, hors de son filtre.
 * La trace `decision_finished` ne porte que des noms, des tailles et des compteurs : ni l'état, ni les questions, ni les réponses.
 */

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Forme d'une question, contrôlée avant tout appel. Rend une copie réduite aux champs du contrat de Pi. */
function question(name: string, value: unknown): ClassifierQuestion {
  if (!name.trim()) throw new AgentRunError("decide : chaque question porte un nom non vide.");
  const label = `decide : question ${JSON.stringify(name)}`;
  if (!object(value)) throw new AgentRunError(`${label} : objet {'type', 'instructions', 'criteria'} requis.`);
  const { type, instructions, criteria } = value;
  if (type !== "choice" && type !== "score" && type !== "bool") throw new AgentRunError(`${label} : type choice, score ou bool requis.`);
  if (!text(instructions)) throw new AgentRunError(`${label} : instructions texte non vide requis.`);
  if (type === "choice") {
    if (!object(criteria) || Object.keys(criteria).length < 2 || !Object.entries(criteria).every(([key, item]) => text(key) && text(item))) {
      throw new AgentRunError(`${label} : criteria doit associer au moins deux libellés non vides à une description texte non vide.`);
    }
    return { type, instructions, criteria: { ...criteria } as Record<string, string> };
  }
  if (type === "score") {
    if (!Array.isArray(criteria) || criteria.length < 2 || !criteria.every(text)) {
      throw new AgentRunError(`${label} : criteria doit être une liste ordonnée d'au moins deux textes non vides.`);
    }
    return { type, instructions, criteria: [...criteria] };
  }
  if (!object(criteria) || !text(criteria.true) || !text(criteria.false) || Object.keys(criteria).length !== 2) {
    throw new AgentRunError(`${label} : criteria doit valoir {'true': texte, 'false': texte}, deux textes non vides.`);
  }
  return { type, instructions, criteria: { true: criteria.true, false: criteria.false } };
}

/** Requête `decide.classify` validée : modèle choisi, état JSON et questions. */
function classifyRequest(data: Record<string, unknown>) {
  const selector = data.model ?? DEFAULT_DECISION_MODEL;
  if (!text(selector)) throw new AgentRunError(`decide : model doit être un sélecteur provider/id, ou omis pour ${DEFAULT_DECISION_MODEL}.`);
  if (!object(data.state)) throw new AgentRunError("decide : state doit être un objet JSON (ni liste ni null).");
  if (!object(data.questions) || !Object.keys(data.questions).length) throw new AgentRunError("decide : questions doit être un objet non vide, nom → question.");
  const questions = Object.fromEntries(Object.entries(data.questions).map(([name, value]) => [name, question(name, value)]));
  return { selector, state: data.state as JsonObject, questions };
}

/** Usage réduit aux compteurs et au coût total. */
function usageOf(result: ClassifierResult) {
  const usage = result.usage;
  if (!usage) return undefined;
  return { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, totalTokens: usage.totalTokens, cost: { total: usage.cost.total } };
}

/** File d'attente des appels en vol, commune à la session et servie dans l'ordre d'arrivée. Une attente annulée quitte la file. */
class Slots {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly limit: number;

  constructor(limit: number) { this.limit = limit; }

  async acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    if (this.active < this.limit && !this.waiting.length) this.active++;
    else await new Promise<void>((resolve, reject) => {
      const grant = () => { signal.removeEventListener("abort", abort); resolve(); };
      const abort = () => {
        const index = this.waiting.indexOf(grant);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(new AgentRunError("decide : attente interrompue avant l'appel au modèle."));
      };
      this.waiting.push(grant);
      signal.addEventListener("abort", abort, { once: true });
    });
    let released = false;
    // La place passe directement au premier en attente : aucun nouvel arrivant ne la prend entre-temps.
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next(); else this.active--;
    };
  }
}

export class DecisionService {
  private readonly slots: Slots;
  private readonly access: ModelAccess;
  private readonly onTrace?: ReplObserver;

  constructor(access: ModelAccess, limit: number, onTrace?: ReplObserver) {
    this.access = access;
    this.slots = new Slots(limit);
    this.onTrace = onTrace;
  }

  handle(agentId: string, cellId: string | undefined, data: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    switch (data.type) {
      case "decide.models": return this.models(data, signal);
      case "decide.classify": return this.classify(agentId, cellId, data, signal);
      default: throw new AgentRunError(`Unsupported host_request: ${String(data.type)}.`);
    }
  }

  private async models(data: Record<string, unknown>, signal: AbortSignal) {
    if (typeof data.query !== "string" || !Number.isInteger(data.limit) || Number(data.limit) < 1 || Number(data.limit) > 100) {
      throw new AgentRunError("decide.models : query texte, limit entre 1 et 100 requis.");
    }
    const query = data.query.toLowerCase();
    const models = await this.access.listClassifiers({ configuredOnly: true, signal });
    return { models: models.filter(model => `${model.provider}/${model.id} ${model.name}`.toLowerCase().includes(query)).slice(0, Number(data.limit))
      .map(model => ({ provider: model.provider, id: model.id, name: model.name, selector: `${model.provider}/${model.id}`,
        contextWindow: model.contextWindow, input: [...model.input] })) };
  }

  private async classify(agentId: string, cellId: string | undefined, data: Record<string, unknown>, signal: AbortSignal) {
    // Tout refus de forme ou de modèle part avant la file et avant tout appel : ce n'est pas une décision.
    const { selector, state, questions } = classifyRequest(data);
    const model = this.access.resolveClassifier(selector);
    const release = await this.slots.acquire(signal);
    // La place a pu être donnée juste avant l'annulation, qui ne retire alors plus rien de la file : la rendre sans appeler.
    if (signal.aborted) {
      release();
      throw new AgentRunError("decide : attente interrompue avant l'appel au modèle.");
    }
    const names = Object.keys(questions), started = performance.now();
    let result: ClassifierResult | undefined, status: number | undefined;
    try {
      result = await this.access.classify(model, { state, questions }, { signal, onResponse: response => { status = response.status; } });
    } catch { /* Pi ne rejette pas ; un accès injecté peut le faire. */ } finally { release(); }
    const durationMs = Math.round(performance.now() - started), usage = result && usageOf(result);
    const trace = { type: "decision_finished", agentId, ...(cellId ? { cellId } : {}), model: `${model.provider}/${model.id}`,
      questions: names.length, stateChars: JSON.stringify(state).length, durationMs, ...(usage ? { usage } : {}) };
    // Le message brut du fournisseur ne va qu'au Python de l'agent : la trace et le journal gardent une phrase fixe.
    const fail: (shown: string, traced?: string) => never = (shown, traced = shown) => {
      this.onTrace?.({ ...trace, status: "error", error: traced });
      throw new AgentRunError(shown);
    };
    if (!result) return fail("decide : échec de l'appel au modèle de décision.");
    if (result.stopReason === "aborted") fail("decide : décision interrompue.");
    if (result.stopReason !== "stop") {
      fail(`decide : ${result.errorMessage || "échec du modèle de décision."}`,
        `decide : échec du fournisseur${status ? ` (HTTP ${status})` : ""} ; message omis du journal.`);
    }
    // Jamais de réponse partielle : chaque question a sa réponse, du même type qu'elle.
    // Propriétés propres seulement : une question peut s'appeler __proto__ ou toString.
    const answers = Object.fromEntries(names.map(name => {
      const answer = result.answers && Object.hasOwn(result.answers, name) ? result.answers[name] : undefined, expected = questions[name]!.type;
      if (!answer) return fail(`decide : réponse manquante pour la question ${JSON.stringify(name)}.`, "decide : réponse manquante pour une question.");
      if (answer.type !== expected) {
        fail(`decide : réponse d'un autre type que la question ${JSON.stringify(name)} (${String(answer.type)} au lieu de ${expected}).`,
          "decide : réponse d'un autre type que sa question.");
      }
      return [name, answer] as const;
    })) as Record<string, ClassifierAnswer>;
    this.onTrace?.({ ...trace, status: "done" });
    return { model: `${model.provider}/${model.id}`, answers, usage: usage ?? null, durationMs };
  }
}

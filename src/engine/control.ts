import { isSandboxProfile, type SandboxProfile } from "../child-sandbox.ts";
import { createGondolinSetup, type GondolinSetup, type SandboxCheck } from "../infra/gondolin-setup.ts";
import { homedir } from "node:os";
import { canPriceWorker } from "../routing/router.ts";
import { personalRouting, saveWorkerFilter, type RoutingConfig, type WorkerFilter } from "../routing/config.ts";
import { discoveryEnabled } from "../discovery-config.ts";
import { updateDiscovery } from "./discovery-setup.ts";
import { AgentRunError } from "../agent-run.ts";
import { COMPACT_AT_INVALID, MIN_COMPACT_AT } from "../compaction/service.ts";
import { ADVISOR_OFF } from "../advisor.ts";
import { DEFAULT_ADVISOR_MODEL, DEFAULT_DECISION_MODEL, EFFORT_LEVELS, PROVIDERS, SUGGESTED_MODELS, saveCheckedKey } from "../models.ts";
import type { ManagedModelAccess, ModelAccessCheck, ProviderAccess } from "../models.ts";
import { readPreferences, writePreferences } from "../preferences.ts";
import type { Preferences } from "../preferences.ts";
import type { AgentSession } from "../session.ts";

/** État des réglages publié aux interfaces. Aucun secret : des noms, des états et des chemins. */
export interface EngineSettings {
  model: string;
  effort: string;
  /** Modèle interrogé par `advise`, ou « off ». */
  advisor?: string;
  /** Advisor des sessions quand `defaults.advisor` est absent. */
  originalAdvisor?: string;
  effectiveEffort: string;
  efforts: readonly string[];
  /** Faux quand le modèle courant n'a pas d'accès utilisable : les envois sont alors refusés avec `reason`. */
  available: boolean;
  reason?: string;
  providers: ProviderAccess[];
  /** `suggested` : modèle proposé quand on vient de connecter ce fournisseur. */
  models: { id: string; name: string; provider: string; connected: boolean; contextWindow: number; suggested?: true }[];
  /** Modèle par défaut de `decide`, et s'il a un accès. */
  decisions?: { model: string; name: string; available: boolean };
  /** Modèles favoris, communs à toutes les sessions, dans l'ordre où ils ont été ajoutés. */
  favoriteModels?: string[];
  defaults: Omit<Preferences, "favoriteModels">;
  workerFilter?: WorkerFilter & { available: string[] };
  discovery?: { enabled: boolean };
  sandbox?: { session: SandboxProfile; default?: SandboxProfile; override?: SandboxProfile; checks: SandboxCheck[] };
  /** Compactage automatique du principal : `compactAt` est le seuil en vigueur, `automatic` celui d'origine, `chosen` le choix de la session. Sans compaction, `enabled` est faux. */
  compaction?: { enabled: boolean; window: number; compactAt?: number; automatic?: number; chosen?: number };
  /** Dossier des réglages, abrégé avec `~`. */
  storage: string;
}

export type AuthNotice = { state: "url"; url: string } | { state: "code"; url: string; code: string }
  | { state: "info"; message: string } | { state: "prompt"; message: string; options?: AuthOption[] };
/** Choix proposé par le fournisseur : la réponse attendue est son `id`. */
export interface AuthOption { id: string; label: string }
export interface AuthInteraction { signal: AbortSignal; notify(notice: AuthNotice): void; prompt(message: string, options?: AuthOption[]): Promise<string> }

/** Capacités de réglage que le moteur expose à ses clients. Chacune refuse avec `AgentRunError` et un message affichable. */
export interface EngineControl {
  settings(): Promise<EngineSettings>;
  setup?: Pick<GondolinSetup, "prepare" | "test">;
  configure(change: { model?: string; effort?: string; compactAt?: number; advisor?: string }): Promise<void>;
  setDefault(change: Preferences): Promise<void>;
  /** Ajoute ou retire un seul favori : une page à la liste périmée n'efface pas les favoris ajoutés depuis une autre session. */
  setFavorite?(model: string, favorite: boolean): Promise<void>;
  setWorkerFilter?(filter: WorkerFilter, expected: WorkerFilter): Promise<void>;
  setDiscovery?(enabled: boolean): Promise<void>;
  login(provider: string, interaction: AuthInteraction): Promise<void>;
  logout(provider: string): Promise<void>;
  setKey(provider: string, key: string): Promise<void>;
}

export function createEngineControl(options: {
  access: ManagedModelAccess;
  sandbox?: { session: SandboxProfile; override?: SandboxProfile };
  setup?: GondolinSetup;
  session(): AgentSession | undefined;
  authDirectory: string;
  routingHome?: string;
  authStorageNotice?: string;
  signal: AbortSignal;
  /** Vérification déjà faite au démarrage : elle évite un second appel réseau à la première lecture. */
  check?: ModelAccessCheck;
  /** Refus du modèle demandé au lancement. Il tient jusqu'à un choix de la personne : le modèle de repli ne sert jamais sans elle. */
  invalidModel?: string;
}): EngineControl {
  const { access, signal } = options;
  const setup = options.setup ?? createGondolinSetup();
  const sandbox = options.sandbox ?? { session: "local" };
  // Un accès manquant se relit à chaque fois : Ollama peut démarrer sans qu'aucun réglage ne change ici, et les autres cas ne coûtent aucune requête.
  const settled = (verified?: ModelAccessCheck) => verified?.state === "missing" ? undefined : verified;
  let check: ModelAccessCheck | undefined = options.invalidModel ? { state: "missing", note: options.invalidModel } : settled(options.check);
  // Chaque changement d'accès ou de sandbox périme les lectures en cours : une réponse lente ne doit pas réécrire l'état d'après.
  let generation = 0;
  const stale = () => { generation++; check = undefined; };
  const session = (): AgentSession => {
    const current = options.session();
    if (!current) throw new AgentRunError("Session unavailable.");
    return current;
  };
  const storage = () => { if (options.authStorageNotice) throw new AgentRunError(options.authStorageNotice); };
  const save = (change: Preferences) => {
    try { writePreferences(options.authDirectory, change); }
    catch { throw new AgentRunError("Could not save settings. Check that preferences.json in the settings directory is valid and writable."); }
  };
  const home = homedir();
  /** Le modèle par défaut de `decide`. Un catalogue qui ne le connaît plus n'empêche pas de lire les autres réglages. */
  const decisionModel = async (): Promise<EngineSettings["decisions"]> => {
    try {
      const { provider, id, name } = access.resolveClassifier(DEFAULT_DECISION_MODEL, { requireAuth: false });
      const reachable = await access.listClassifiers({ configuredOnly: true, signal });
      return { model: DEFAULT_DECISION_MODEL, name, available: reachable.some(item => item.provider === provider && item.id === id) };
    } catch { return undefined; }
  };
  return {
    setup: { prepare: (stop, onProgress) => setup.prepare(stop, onProgress).finally(() => { generation++; }), test: (profile, stop) => setup.test(profile, stop) },
    async settings() {
      const started = generation;
      const current = session(), model = current.agent.state.model, policy = current.thinking, thresholds = current.compaction?.thresholds;
      let verified = check;
      if (!verified) {
        verified = await access.verifyAccess(model, signal);
        if (started === generation) check = settled(verified);
      }
      const [providers, checks] = await Promise.all([access.providers(signal), setup.status()]);
      const workers = access.availableWorkers ? await access.availableWorkers(undefined, signal) : access.list({ configuredOnly: true });
      const decisions = await decisionModel();
      // Modèle ou accès changé pendant ces attentes : elles décrivent l'état d'avant.
      if (started !== generation) return this.settings();
      // Les fichiers se lisent après la dernière attente : une lecture lente n'écrase pas un choix publié entre-temps.
      const { favoriteModels = [], ...defaults } = readPreferences(options.authDirectory);
      // Un fichier illisible refuse les délégations avec sa raison, pas la lecture des autres réglages.
      let personal: RoutingConfig | undefined;
      try { if (options.routingHome) personal = personalRouting(options.routingHome); } catch { /* La trame part sans `workerFilter`. */ }
      const workerFilter = personal && {
        allow: personal.allow ?? null, crossProvider: personal.crossProvider === true,
        available: workers.filter(canPriceWorker).map(m => m.provider + "/" + m.id),
      };
      const connected = new Set(access.list({ configuredOnly: true }).map(item => `${item.provider}/${item.id}`));
      const offered = new Set<string>(PROVIDERS.map(provider => provider.id));
      const suggested = new Set<string>(Object.values(SUGGESTED_MODELS));
      const available = verified.state !== "missing" && verified.state !== "denied";
      return {
        model: `${model.provider}/${model.id}`, effort: policy.requestedThinkingLevel, advisor: current.advisor, originalAdvisor: DEFAULT_ADVISOR_MODEL, effectiveEffort: policy.effectiveThinkingLevel,
        efforts: policy.supportedThinkingLevels, available, ...(available ? {} : { reason: verified.note ?? "Model access unavailable." }),
        providers,
        models: access.list().filter(item => offered.has(item.provider)).map(item => { const id = `${item.provider}/${item.id}`; return { id, name: item.name, provider: item.provider, connected: connected.has(id), contextWindow: item.contextWindow, ...(suggested.has(id) ? { suggested: true as const } : {}) }; }),
        ...(decisions ? { decisions } : {}),
        ...(workerFilter ? { workerFilter } : {}),
        discovery: { enabled: discoveryEnabled() },
        favoriteModels, defaults, sandbox: { ...sandbox, default: defaults.childSandbox, checks },
        compaction: thresholds?.adjustable ? { enabled: true, window: thresholds.window, compactAt: thresholds.compactAt, automatic: thresholds.automatic,
          ...(thresholds.chosen !== undefined ? { chosen: thresholds.chosen } : {}) } : { enabled: false, window: model.contextWindow },
        storage: options.authDirectory.startsWith(home) ? `~${options.authDirectory.slice(home.length)}` : options.authDirectory,
      };
    },
    async configure(change) {
      const current = session();
      await current.waitForResumeSave();
      current.configure(change);
      stale();
    },
    async setWorkerFilter(filter, expected) {
      if (!options.routingHome) throw new AgentRunError("Worker settings are unavailable.");
      const known = new Set(access.list().map(m => m.provider + "/" + m.id));
      const previous = personalRouting(options.routingHome);
      if (filter.allow?.some(id => !known.has(id) && !previous.allow?.includes(id))) throw new AgentRunError("Unknown worker model.");
      saveWorkerFilter(filter, options.routingHome, expected);
    },
    setDiscovery(enabled) { return updateDiscovery(enabled, signal); },
    async setDefault(change) {
      storage();
      if (change.childSandbox !== undefined && !isSandboxProfile(change.childSandbox)) throw new AgentRunError("Invalid sandbox profile.");
      const known = (selector: string) => { const model = access.resolve(selector, { requireAuth: false }); return `${model.provider}/${model.id}`; };
      if (change.model) change = { ...change, model: known(change.model) };
      if (change.advisor && change.advisor !== ADVISOR_OFF) change = { ...change, advisor: known(change.advisor) };
      if (change.effort && !(EFFORT_LEVELS as readonly string[]).includes(change.effort)) throw new AgentRunError(`Invalid effort: ${EFFORT_LEVELS.join(", ")}.`);
      const { compactAt } = change;
      if (compactAt !== undefined && (!Number.isSafeInteger(compactAt) || (compactAt !== 0 && compactAt < MIN_COMPACT_AT))) throw new AgentRunError(COMPACT_AT_INVALID);
      save(change);
    },
    async setFavorite(id, favorite) {
      storage();
      const favorites = readPreferences(options.authDirectory).favoriteModels ?? [];
      // Retirer ne vérifie rien : le modèle a pu quitter le catalogue depuis.
      if (!favorite) { save({ favoriteModels: favorites.filter(item => item !== id) }); return; }
      const model = access.resolve(id, { requireAuth: false }), added = `${model.provider}/${model.id}`;
      if (!favorites.includes(added)) save({ favoriteModels: [...favorites, added] });
    },
    async login(provider, interaction) {
      storage();
      try {
        await access.login(provider, { signal: AbortSignal.any([signal, interaction.signal]), prompt: prompt => interaction.prompt(prompt.message, prompt.type === "select" ? prompt.options.map(({ id, label }) => ({ id, label })) : undefined),
          notify(event) {
            if (event.type === "auth_url") interaction.notify({ state: "url", url: event.url });
            else if (event.type === "device_code") interaction.notify({ state: "code", url: event.verificationUri, code: event.userCode });
            else interaction.notify({ state: "info", message: event.message });
          } });
      } finally { stale(); }
    },
    async logout(provider) {
      storage();
      try { await access.forget(provider, signal); } finally { stale(); }
    },
    async setKey(provider, key) {
      storage();
      await saveCheckedKey({ probeKey: access.probeKey, setKey: (...args) => access.setKey(...args).finally(stale) }, provider, key, signal);
    },
  };
}

import { isSandboxProfile, type SandboxProfile } from "../child-sandbox.ts";
import { createGondolinSetup, type GondolinSetup, type SandboxCheck } from "../infra/gondolin-setup.ts";
import { homedir } from "node:os";
import { canPriceWorker } from "../routing/router.ts";
import { personalRouting, saveWorkerFilter, type RoutingConfig, type WorkerFilter } from "../routing/config.ts";
import { discoveryEnabled } from "../discovery-config.ts";
import { updateDiscovery } from "./discovery-setup.ts";
import { AgentRunError } from "../agent-run.ts";
import { validChoices, type BudgetChoices, type ContextBudget } from "../context-budget.ts";
import { ADVISOR_OFF } from "../advisor.ts";
import { CHATGPT_MODEL, DEFAULT_MODEL, DEFAULT_ADVISOR_MODEL, DEFAULT_DECISION_MODEL, EFFORT_LEVELS, PROVIDERS, SUGGESTED_MODELS, suggestedModel, saveCheckedKey } from "../models.ts";
import type { ManagedModelAccess, ModelAccessCheck, ProviderAccess } from "../models.ts";
import { chatGPTConnection } from "../model-auth.ts";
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
  models: { id: string; name: string; provider: string; connected: boolean; contextWindow: number; excluded?: true; suggested?: true }[];
  /** Modèle par défaut de `decide`, et s'il a un accès. */
  decisions?: { model: string; name: string; available: boolean };
  /** Modèles favoris, communs à toutes les sessions, dans l'ordre où ils ont été ajoutés. */
  favoriteModels?: string[];
  budget?: ContextBudget;
  defaultBudget?: ContextBudget;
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
  /** Vrai si l'accès qui manque peut revenir sans réglage, parce qu'Ollama démarre : `settings` le relit alors à chaque appel. */
  mayRecover?(): boolean;
  setup?: Pick<GondolinSetup, "prepare" | "test">;
  configure(change: BudgetChoices & { model?: string; effort?: string; advisor?: string }): Promise<void>;
  setDefault(change: Preferences): Promise<void>;
  /** Vérifie l’accès et applique le premier modèle sans remplacer une préférence existante. */
  activate?(model: string, connection: string, initial: boolean): Promise<void>;
  /** Ajoute ou retire un seul favori : une page à la liste périmée n'efface pas les favoris ajoutés depuis une autre session. */
  setFavorite?(model: string, favorite: boolean): Promise<void>;
  setWorkerFilter?(filter: WorkerFilter, expected: WorkerFilter): Promise<void>;
  setDiscovery?(enabled: boolean): Promise<void>;
  login(provider: string, interaction: AuthInteraction): Promise<void>;
  logout(provider: string): Promise<void>;
  setKey(provider: string, key: string): Promise<void>;
}

/** Une action explicite sur une seule tuile. L’ordre du catalogue peut changer ; ni un autre compte,
 * ni une clé d’environnement trouvée en parallèle ne peuvent servir de solution de repli. */
export async function selectProvider(control: EngineControl, provider: string, connection: string) {
  const before = await control.settings();
  const matches = (state: EngineSettings) => state.providers.some(item => item.id === provider && item.connection === connection);
  if (!matches(before)) throw new AgentRunError("Connection changed. Choose a provider again.");
  const models = before.models.filter(item => item.provider === provider && item.connected && !item.excluded)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const chosen = models.find(item => item.id === before.defaults.model) ?? models.find(item => item.id === before.model)
    ?? models.find(item => item.suggested) ?? models[0];
  if (!chosen) throw new AgentRunError(provider === "ollama" ? "No usable model. Install a chat model in Ollama, then try again."
    : "No chat model available for this account. Check your access or choose another provider.");
  if (!control.activate) throw new AgentRunError("Provider setup unavailable. Use Settings instead.");
  await control.activate(chosen.id, connection, chosen.id !== before.defaults.model && chosen.id !== before.model);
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
  defaultSelector?: string;
  check?: ModelAccessCheck;
}): EngineControl {
  const { access, signal } = options;
  const setup = options.setup ?? createGondolinSetup();
  const sandbox = options.sandbox ?? { session: "local" };
  let check = options.check;
  // Les autres accès manquants ne reviennent que par un réglage de ce moteur : une clé enregistrée ailleurs ne sert pas encore à ses tours.
  const mayRecover = () => check?.state === "missing" && options.session()?.agent.state.model.provider === "ollama";
  // Chaque changement d'accès ou de sandbox périme les lectures en cours : une réponse lente ne doit pas réécrire l'état d'après.
  let generation = 0;
  const stale = () => { generation++; check = undefined; };
  const session = (): AgentSession => {
    const current = options.session();
    if (!current) throw new AgentRunError("Session unavailable.");
    return current;
  };
  const storage = () => { if (options.authStorageNotice) throw new AgentRunError(options.authStorageNotice); };
  const save = (change: Preferences, connection?: string) => {
    try { writePreferences(options.authDirectory, change, connection ? { connection, model: CHATGPT_MODEL } : undefined); }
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
    mayRecover,
    setup: { prepare: (stop, onProgress) => setup.prepare(stop, onProgress).finally(() => { generation++; }), test: (profile, stop) => setup.test(profile, stop) },
    async settings() {
      const started = generation;
      const current = session(), model = current.agent.state.model, policy = current.thinking;
      let verified = mayRecover() ? undefined : check;
      if (!verified) {
        verified = await access.verifyAccess(model, signal);
        if (started === generation) check = verified;
      }
      const [providers, checks] = await Promise.all([access.providers(signal), setup.status()]);
      const workers = access.availableWorkers ? await access.availableWorkers(undefined, signal) : access.list({ configuredOnly: true });
      const decisions = await decisionModel();
      const nextSelector = options.defaultSelector || readPreferences(options.authDirectory).model || DEFAULT_MODEL;
      if (current.budget) {
        await access.prepareContext?.(model.provider, signal);
        const provider = nextSelector.includes("/") ? nextSelector.split("/")[0]! : "openai";
        if (provider !== model.provider) await access.prepareContext?.(provider, signal);
      }
      // Modèle ou accès changé pendant ces attentes : elles décrivent l'état d'avant.
      if (started !== generation) return this.settings();
      // Les fichiers se lisent après la dernière attente : une lecture lente n'écrase pas un choix publié entre-temps.
      const { favoriteModels = [], ...defaults } = readPreferences(options.authDirectory);
      let defaultBudget: ContextBudget | undefined;
      if (current.budget) {
        current.refreshBudgetIfIdle();
        let next;
        try { next = access.resolve(options.defaultSelector || defaults.model || DEFAULT_MODEL, { requireAuth: false }); }
        catch { next = access.list().find(m => `${m.provider}/${m.id}` === DEFAULT_MODEL); }
        if (next) defaultBudget = current.previewBudget(next, defaults);
      }
      const thresholds = current.compaction?.thresholds;
      // Un fichier illisible refuse les délégations avec sa raison, pas la lecture des autres réglages.
      let personal: RoutingConfig | undefined;
      try { if (options.routingHome) personal = personalRouting(options.routingHome); } catch { /* La trame part sans `workerFilter`. */ }
      const workerFilter = personal && {
        allow: personal.allow ?? null, crossProvider: personal.crossProvider === true,
        available: workers.filter(canPriceWorker).map(m => m.provider + "/" + m.id),
      };
      const connected = new Set(access.list({ configuredOnly: true }).map(item => `${item.provider}/${item.id}`));
      // Pi filtre certains modèles selon le mode d’authentification, avant tout filtre de routage des workers.
      const reachable = new Set(workers.map(item => `${item.provider}/${item.id}`));
      const offered = new Set<string>(PROVIDERS.map(provider => provider.id));
      const suggested = new Set(providers.map(({ id, connection }) => connection === "none"
        ? SUGGESTED_MODELS[id as keyof typeof SUGGESTED_MODELS]
        : suggestedModel(id, reachable, connection === "oauth" && defaults.model === CHATGPT_MODEL)));
      const available = verified.state !== "missing" && verified.state !== "denied";
      return {
        model: `${model.provider}/${model.id}`, effort: policy.requestedThinkingLevel, advisor: current.advisor, originalAdvisor: DEFAULT_ADVISOR_MODEL, effectiveEffort: policy.effectiveThinkingLevel,
        efforts: policy.supportedThinkingLevels, available, ...(available ? {} : { reason: verified.note ?? "Model access unavailable." }),
        providers,
        models: access.list().filter(item => offered.has(item.provider)).map(item => { const id = `${item.provider}/${item.id}`; return { id, name: item.name, provider: item.provider, connected: connected.has(id), ...(connected.has(id) && !reachable.has(id) ? { excluded: true as const } : {}), contextWindow: item.contextWindow, ...(suggested.has(id) && (!connected.has(id) || reachable.has(id)) ? { suggested: true as const } : {}) }; }),
        ...(decisions ? { decisions } : {}),
        ...(workerFilter ? { workerFilter } : {}),
        discovery: { enabled: discoveryEnabled() },
        ...(current.budget ? { budget: current.budget, defaultBudget } : {}),
        favoriteModels, defaults, sandbox: { ...sandbox, default: defaults.childSandbox, checks },
        compaction: thresholds?.adjustable ? { enabled: true, window: thresholds.window, compactAt: thresholds.compactAt, automatic: thresholds.automatic,
          ...(thresholds.chosen !== undefined ? { chosen: thresholds.chosen } : {}) } : { enabled: false, window: current.agent.state.model.contextWindow },
        storage: options.authDirectory.startsWith(home) ? `~${options.authDirectory.slice(home.length)}` : options.authDirectory,
      };
    },
    async activate(id, connection, initial) {
      storage();
      const started = generation, current = session(), active = current.agent.state.model;
      // La reprise et les options de lancement priment sur le défaut global du même fournisseur.
      if (options.defaultSelector && id.startsWith(`${active.provider}/`)) {
        id = `${active.provider}/${active.id}`;
        initial = false;
      }
      const candidate = access.resolve(id);
      const version = access.credentialVersion?.(candidate.provider);
      if (initial && ["github-copilot", "openai", "opencode-go", "kimi-coding"].includes(candidate.provider)) {
        const connected = new Set(access.list({ configuredOnly: true }).map(item => `${item.provider}/${item.id}`));
        if (suggestedModel(candidate.provider, connected) !== id)
          throw new AgentRunError("The suggested model is unavailable. Choose a model in Settings.");
      }
      const choose = initial && !options.defaultSelector && !readPreferences(options.authDirectory).model;
      const account = choose && id === SUGGESTED_MODELS.openai && connection === "oauth" ? chatGPTConnection(options.authDirectory) : undefined;
      if (account && await access.initialChatGPT?.(signal)) {
        const available = await access.availableWorkers?.("openai", signal);
        if (available?.some(item => `${item.provider}/${item.id}` === CHATGPT_MODEL)) id = CHATGPT_MODEL;
      }
      const model = id === `${candidate.provider}/${candidate.id}` ? candidate : access.resolve(id);
      await access.prepareContext?.(model.provider, signal);
      const verified = await access.verifyAccess(model, signal);
      if (verified.state === "missing" || verified.state === "denied") throw new AgentRunError(verified.note ?? "Model access unavailable.");
      await current.waitForResumeSave();
      const providers = await access.providers(signal);
      if (started !== generation || session() !== current || version !== access.credentialVersion?.(model.provider) || !providers.some(item => item.id === model.provider && item.connection === connection)
          || !access.list({ configuredOnly: true }).some(item => `${item.provider}/${item.id}` === id))
        throw new AgentRunError("Model or connection changed. Choose a provider again.");
      // Aucune attente entre la relecture, l’écriture et l’application : un refus de stockage laisse la session intacte.
      const defaults = readPreferences(options.authDirectory);
      if (choose && defaults.model) throw new AgentRunError("Model changed. Choose a provider again.");
      const setModel = !options.defaultSelector && !defaults.model;
      const bound = id === CHATGPT_MODEL && setModel ? account : undefined;
      if (bound && bound !== chatGPTConnection(options.authDirectory)) throw new AgentRunError("Connection changed. Choose a provider again.");
      save({ onboarded: true, ...(setModel ? { model: bound ? SUGGESTED_MODELS.openai : id } : {}) }, bound);
      try {
        const previous = current.agent.state.model;
        if (`${previous.provider}/${previous.id}` !== id) current.configure({ model: id });
      } catch (error) {
        save({ onboarded: defaults.onboarded, ...(setModel ? { model: undefined } : {}) });
        throw error;
      }
      generation++;
      check = verified;
    },
    async configure(change) {
      const current = session();
      if (change.model) await access.prepareContext?.(change.model.includes("/") ? change.model.split("/")[0]! : "openai", signal);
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
      if (!validChoices(change)) throw new AgentRunError("Invalid context window or compaction threshold.");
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

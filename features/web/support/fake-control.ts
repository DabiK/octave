import type { SandboxProfile } from "../../../src/child-sandbox.ts";
import type { GondolinSetup } from "../../../src/infra/gondolin-setup.ts";
// Faux réglages du moteur : fournisseurs, modèles et effort publiés à la page, sans connexion réelle ni clé.
// La connexion à ChatGPT donne un lien d'autorisation fictif et n'aboutit que quand le scénario le décide.
import { AgentRunError } from "../../../src/agent-run.ts";
import type { AuthInteraction, EngineControl, EngineSettings } from "../../../src/engine/control.ts";
import { PROVIDERS } from "../../../src/models.ts";
import type { ProviderAccess } from "../../../src/models.ts";
import type { Preferences } from "../../../src/preferences.ts";
import type { OctaveWorld } from "./world.ts";

type Connection = ProviderAccess["connection"];

/** Catalogue du faux moteur : deux modèles ChatGPT, deux modèles Claude dont le proposé n'est pas le premier, un modèle OpenCode Go,
 *  un modèle OpenRouter, dont l'identifiant garde la marque et compte donc deux barres, et un modèle local, connu une fois Ollama connecté. */
const MODELS: Omit<EngineSettings["models"][number], "connected">[] = [
  { id: "openai/gpt-essai", name: "Essai", provider: "openai", contextWindow: 400_000, suggested: true },
  { id: "openai/gpt-essai-pro", name: "Essai pro", provider: "openai", contextWindow: 400_000 },
  { id: "anthropic/claude-essai-1", name: "Claude Essai 1", provider: "anthropic", contextWindow: 200_000 },
  { id: "anthropic/claude-essai", name: "Claude Essai", provider: "anthropic", contextWindow: 1_000_000, suggested: true },
  { id: "opencode-go/deepseek-v4.1-flash", name: "DeepSeek Flash", provider: "opencode-go", contextWindow: 128_000, suggested: true },
  { id: "openrouter/anthropic/claude-essai", name: "Anthropic: Claude Essai", provider: "openrouter", contextWindow: 1_000_000, suggested: true },
  { id: "ollama/qwen-essai:27b", name: "qwen-essai:27b", provider: "ollama", contextWindow: 65_536 },
];
/** Lien d'autorisation fictif, jamais ouvert par les scénarios. */
export const AUTH_URL = "https://auth.exemple.test/autoriser";
/** Point d'attente de la connexion à ChatGPT ou à GitHub Copilot, ouvert par l'étape qui la fait aboutir. */
export const AUTHORIZED = "autorisation du fournisseur";
/** Raison donnée par le moteur tant qu'Ollama ne répond pas. */
export const OLLAMA_OFF = "Ollama does not answer at http://127.0.0.1:11434. Start it, then try again.";

type Budget = NonNullable<EngineSettings["budget"]>;
type Choices = Pick<Budget, "windowChoice" | "compactTarget">;

/** Réponses du fournisseur fictif : seul le modèle d'essai annonce un maximum, avec une réserve simulée de 5 %. */
function simulatedBudget(model: string, { windowChoice, compactTarget }: Choices, enabled: boolean): Budget {
  const defaultWindow = 400_000, maxWindow = model === "openai/gpt-essai" ? 800_000 : undefined;
  const window = Math.min(maxWindow ?? defaultWindow, windowChoice === "max" ? maxWindow ?? defaultWindow : windowChoice || defaultWindow);
  const automatic = Math.floor(window * 0.85), limit = Math.floor(window * 0.95);
  const requested = typeof compactTarget === "string" ? Math.floor(window * parseInt(compactTarget, 10) / 100) : compactTarget || automatic;
  return { model, source: "Simulated", window, defaultWindow, maxWindow, windowChoice, compactTarget, enabled, net: 85, limit,
    windowReason: !maxWindow ? "Extended capacity is unknown." : undefined,
    ...(enabled ? { automatic, compactAt: Math.min(requested, limit), compactReason: requested > limit ? "Limited by response reserve." : undefined } : {}) };
}

export class FakeControl implements EngineControl {
  private readonly world: OctaveWorld;
  private catalog = MODELS;
  model: string;
  effort = "max";
  advisor = "openai/gpt-essai-pro";
  /** Absent : un moteur plus ancien, qui refuse d'enregistrer un advisor par défaut. */
  originalAdvisor?: string = "openai/gpt-essai-pro";
  defaults: Preferences = {};
  /** Réglages par défaut enregistrés, dans l'ordre reçu. */
  readonly saved: Preferences[] = [];
  /** Modèle dont la vérification d'accès traîne : la première publication après l'avoir choisi attend `ms`. */
  slow?: { model: string; ms: number };
  /** Fournisseurs connectés dont le moteur refuse les identifiants. */
  readonly denied = new Set<string>();
  /** Ollama éteint : il refuse la connexion, et une session réglée sur lui n'a pas d'accès. */
  ollamaOff = false;
  /** Ollama démarre juste après la prochaine lecture des réglages, qui le dit encore éteint. */
  ollamaStartsAfterRead = false;
  /** Compactage automatique publié par le moteur ; absent, la page dit que le moteur ne le publie pas. */
  compaction?: EngineSettings["compaction"];
  budgets?: { enabled: boolean };
  private sessionChoice: Choices = {};
  workerFilter: Pick<NonNullable<EngineSettings["workerFilter"]>, "allow" | "crossProvider"> = { allow: null, crossProvider: false };
  async setWorkerFilter(value: typeof this.workerFilter) { this.workerFilter = value; }
  /** Modèles favoris enregistrés, dans l'ordre où ils ont été ajoutés. */
  favoriteModels: string[] = [];
  /** Raison du refus quand le moteur ne peut pas enregistrer les favoris. */
  favoriteRefusal?: string;
  async setFavorite(model: string, favorite: boolean): Promise<void> {
    if (this.favoriteRefusal) throw new AgentRunError(this.favoriteRefusal);
    const others = this.favoriteModels.filter(id => id !== model);
    this.favoriteModels = favorite ? [...others, model] : others;
  }
  discoveryEnabled = false;
  failDiscoveryOnce = false;
  async setDiscovery(enabled: boolean): Promise<void> {
    if (enabled && this.failDiscoveryOnce) {
      this.failDiscoveryOnce = false;
      throw new AgentRunError("Start Ollama and try again.");
    }
    if (enabled) await this.world.engine.wait("Discover");
    this.discoveryEnabled = enabled;
  }
  sandboxProfile?: SandboxProfile;
  /** Faux : la session suit les réglages, sans OCTAVE_CHILD_SANDBOX. */
  sandboxImposed = true;
  vmSupported = true;
  imageReady = true;
  uvReady = true;
  /** Raison donnée par le prochain téléchargement, qui échoue alors. */
  prepareError?: string;
  startupError?: string;
  setup: GondolinSetup = {
    status: async () => !this.vmSupported ? [{ id: "platform", label: "Supported platform", ok: false }] : [
      { id: "guest", label: "Guest Linux Python", ok: true },
      { id: "image", label: "Alpine image", ok: this.imageReady },
      { id: "uv", label: "uv for setup", ok: this.uvReady, detail: "Install uv, then try again." },
    ],
    prepare: async (signal, notify) => {
      notify("Guest Linux Python…");
      notify("Alpine image…");
      await this.world.engine.wait("image Alpine");
      signal.throwIfAborted();
      if (this.prepareError) throw new Error(this.prepareError);
      this.imageReady = true;
    },
    // Le Python local démarre plus vite qu'une VM : le temps affiché dit quel profil a été essayé.
    test: async profile => this.startupError ? { ok: false, error: this.startupError }
      : profile === "local" ? { ok: true, launchMs: 10, readyMs: 140 } : { ok: true, launchMs: 600, readyMs: 1500 },
  };
  connections: Record<string, Connection>;
  private held?: Promise<void>;
  private releaseHeld?: () => void;

  constructor(world: OctaveWorld, model: string, connections: Record<string, Connection>) {
    this.world = world;
    this.model = model;
    this.connections = connections;
  }

  /** Complète le catalogue d'un fournisseur jusqu'à `count` modèles, numérotés à la suite. */
  fillCatalog(provider: string, count: number): void {
    const known = this.catalog.filter(item => item.provider === provider);
    const more = Array.from({ length: count - known.length }, (_, index) => {
      const number = known.length + index + 1;
      return { id: `${provider}/gpt-essai-${number}`, name: `Essai ${number}`, provider, contextWindow: 400_000 };
    });
    this.catalog = [...known, ...more, ...this.catalog.filter(item => item.provider !== provider)];
  }

  /** Retient la publication des réglages jusqu'à `release` : la page s'ouvre d'abord sur sa session. */
  hold(): void { this.held = new Promise(resolve => { this.releaseHeld = resolve; }); }
  release(): void { this.releaseHeld?.(); this.held = undefined; }

  async settings(): Promise<EngineSettings> {
    await this.held;
    if (this.slow?.model === this.model) {
      const { ms } = this.slow;
      this.slow = undefined;
      await new Promise(done => setTimeout(done, ms));
    }
    const provider = this.model.slice(0, this.model.indexOf("/")), denied = this.denied.has(provider), off = provider === "ollama" && this.ollamaOff;
    const available = (this.connections[provider] ?? "none") !== "none" && !denied && !off;
    if (this.ollamaStartsAfterRead) this.ollamaOff = this.ollamaStartsAfterRead = false;
    return {
      model: this.model, effort: this.effort, advisor: this.advisor, originalAdvisor: this.originalAdvisor, effectiveEffort: this.effort, efforts: ["low", "medium", "high", "max"],
      available, ...(available ? {} : { reason: off ? OLLAMA_OFF : denied ? `Access denied for ${provider}.` : "Accès non configuré : connecte un fournisseur." }),
      providers: PROVIDERS.map(item => ({ ...item, connection: this.connections[item.id] ?? "none" })),
      models: this.catalog.filter(item => item.provider !== "ollama" || (this.connections.ollama ?? "none") !== "none").map(item => ({ ...item, connected: (this.connections[item.provider] ?? "none") !== "none" })),
      workerFilter: { ...this.workerFilter, available: this.catalog.filter(m => (this.connections[m.provider] ?? "none") !== "none").map(m => m.id) },
      decisions: { model: "opencode-go/jev-essai", name: "Jev Essai", available: (this.connections["opencode-go"] ?? "none") !== "none" },
      discovery: { enabled: this.discoveryEnabled },
      sandbox: this.sandboxProfile && { session: this.sandboxProfile, ...(this.sandboxImposed ? { override: this.sandboxProfile } : {}),
        default: this.defaults.childSandbox, checks: await this.setup.status() },
      ...(this.compaction ? { compaction: this.compaction } : {}),
      ...(this.budgets ? { budget: simulatedBudget(this.model, this.sessionChoice, this.budgets.enabled),
        defaultBudget: simulatedBudget(this.defaults.model || "openai/gpt-essai", this.defaults, true) } : {}),
      favoriteModels: this.favoriteModels, defaults: this.defaults, storage: "~/.harness",
    };
  }

  async configure(change: Parameters<EngineControl["configure"]>[0]): Promise<void> {
    if (change.model !== undefined && !this.catalog.some(item => item.id === change.model)) throw new AgentRunError(`Modèle inconnu : ${change.model}.`);
    if (change.advisor !== undefined && change.advisor !== "off" && !this.catalog.some(item => item.id === change.advisor)) throw new AgentRunError(`Modèle inconnu : ${change.advisor}.`);
    if (change.model !== undefined) this.model = change.model;
    if (change.advisor !== undefined) this.advisor = change.advisor;
    if (change.effort !== undefined) this.effort = change.effort;
    if (change.windowChoice !== undefined) this.sessionChoice.windowChoice = change.windowChoice;
    if (change.compactTarget !== undefined) this.sessionChoice.compactTarget = change.compactTarget;
  }

  async activate(model: string, connection: string): Promise<void> {
    const provider = model.split("/")[0]!;
    if (this.denied.has(provider) || this.connections[provider] !== connection) throw new AgentRunError("Model access unavailable.");
    await this.configure({ model });
    await this.setDefault({ onboarded: true, ...(!this.defaults.model ? { model } : {}) });
  }

  async setDefault(change: Preferences): Promise<void> {
    this.saved.push(change);
    this.defaults = { ...this.defaults, ...change };
  }

  async login(provider: string, interaction: AuthInteraction): Promise<void> {
    // Ollama répond ou non, sans page à ouvrir.
    if (provider === "ollama") {
      if (this.ollamaOff) throw new AgentRunError(OLLAMA_OFF);
      this.connections.ollama = "local";
      return;
    }
    // Comme GitHub : un code à recopier, sans retour du navigateur.
    interaction.notify(provider === "github-copilot" ? { state: "code", url: AUTH_URL, code: "ABCD-1234" } : { state: "url", url: AUTH_URL });
    await this.world.engine.wait(AUTHORIZED);
    if (interaction.signal.aborted) throw new AgentRunError("Sign-in canceled.");
    this.connections[provider] = "oauth";
  }

  async logout(provider: string): Promise<void> { this.connections[provider] = "none"; }

  async setKey(provider: string): Promise<void> {
    this.connections[provider] = "key";
    this.denied.delete(provider);
  }
}

const controls = new WeakMap<OctaveWorld, FakeControl>();

/** Branche de faux réglages sur le moteur du scénario, avant l'ouverture de la page. */
export function bindControl(world: OctaveWorld, model: string, connections: Record<string, Connection>): FakeControl {
  const control = new FakeControl(world, model, connections);
  world.engine.hub.bindControl(control);
  controls.set(world, control);
  return control;
}

/** Connexions des réglages du scénario, s'il en a préparé : tous les moteurs d'un lanceur partagent les mêmes. */
export const connectionsOf = (world: OctaveWorld): Record<string, Connection> | undefined => controls.get(world)?.connections;

export function controlOf(world: OctaveWorld): FakeControl {
  const control = controls.get(world);
  if (!control) throw new Error("Aucun réglage du moteur : ajoutez l'étape qui le prépare.");
  return control;
}

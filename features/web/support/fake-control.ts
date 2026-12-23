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

/** Catalogue du faux moteur : deux modèles ChatGPT, un modèle Claude, un modèle OpenCode Go. */
const MODELS = [
  { id: "openai/gpt-essai", name: "Essai", provider: "openai", contextWindow: 400_000 },
  { id: "openai/gpt-essai-pro", name: "Essai pro", provider: "openai", contextWindow: 400_000 },
  { id: "anthropic/claude-essai", name: "Claude Essai", provider: "anthropic", contextWindow: 1_000_000 },
  { id: "opencode-go/deepseek-v4.1-flash", name: "DeepSeek Flash", provider: "opencode-go", contextWindow: 128_000 },
];
/** Lien d'autorisation fictif, jamais ouvert par les scénarios. */
export const AUTH_URL = "https://auth.exemple.test/autoriser";
/** Point d'attente de la connexion à ChatGPT, ouvert par l'étape qui la fait aboutir. */
export const AUTHORIZED = "autorisation ChatGPT";

export class FakeControl implements EngineControl {
  private readonly world: OctaveWorld;
  model: string;
  effort = "max";
  advisor = "openai/gpt-essai-pro";
  defaults: Preferences = {};
  /** Compactage automatique publié par le moteur ; absent, la page dit que le moteur ne le publie pas. */
  compaction?: EngineSettings["compaction"];
  workerFilter: Pick<NonNullable<EngineSettings["workerFilter"]>, "allow" | "crossProvider"> = { allow: null, crossProvider: false };
  async setWorkerFilter(value: typeof this.workerFilter) { this.workerFilter = value; }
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
  imageReady = true;
  startupError?: string;
  setup: GondolinSetup = {
    status: async () => [
      { id: "guest", label: "Guest Linux Python", ok: true },
      { id: "image", label: "Alpine image", ok: this.imageReady },
    ],
    prepare: async (signal, notify) => {
      notify("Guest Linux Python…");
      notify("Alpine image…");
      await this.world.engine.wait("image Alpine");
      signal.throwIfAborted();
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

  /** Retient la publication des réglages jusqu'à `release` : la page s'ouvre d'abord sur sa session. */
  hold(): void { this.held = new Promise(resolve => { this.releaseHeld = resolve; }); }
  release(): void { this.releaseHeld?.(); this.held = undefined; }

  async settings(): Promise<EngineSettings> {
    await this.held;
    const provider = this.model.slice(0, this.model.indexOf("/"));
    const available = (this.connections[provider] ?? "none") !== "none";
    return {
      model: this.model, effort: this.effort, advisor: this.advisor, effectiveEffort: this.effort, efforts: ["low", "medium", "high", "max"],
      available, ...(available ? {} : { reason: "Accès non configuré : connecte un fournisseur." }),
      providers: PROVIDERS.map(item => ({ ...item, connection: this.connections[item.id] ?? "none" })),
      models: MODELS.map(item => ({ ...item, connected: (this.connections[item.provider] ?? "none") !== "none" })),
      workerFilter: { ...this.workerFilter, available: MODELS.filter(m => (this.connections[m.provider] ?? "none") !== "none").map(m => m.id) },
      discovery: { enabled: this.discoveryEnabled },
      sandbox: this.sandboxProfile && { session: this.sandboxProfile, ...(this.sandboxImposed ? { override: this.sandboxProfile } : {}),
        default: this.defaults.childSandbox, checks: await this.setup.status() },
      ...(this.compaction ? { compaction: this.compaction } : {}),
      defaults: this.defaults, storage: "~/.harness",
    };
  }

  async configure(change: { model?: string; effort?: string; advisor?: string }): Promise<void> {
    if (change.model !== undefined && !MODELS.some(item => item.id === change.model)) throw new AgentRunError(`Modèle inconnu : ${change.model}.`);
    if (change.advisor !== undefined && change.advisor !== "off" && !MODELS.some(item => item.id === change.advisor)) throw new AgentRunError(`Modèle inconnu : ${change.advisor}.`);
    if (change.model !== undefined) this.model = change.model;
    if (change.advisor !== undefined) this.advisor = change.advisor;
    if (change.effort !== undefined) this.effort = change.effort;
  }

  async setDefault(change: Preferences): Promise<void> { this.defaults = { ...this.defaults, ...change }; }

  async login(provider: string, interaction: AuthInteraction): Promise<void> {
    interaction.notify({ state: "url", url: AUTH_URL });
    await this.world.engine.wait(AUTHORIZED);
    if (interaction.signal.aborted) throw new AgentRunError("Sign-in canceled.");
    this.connections[provider] = "oauth";
  }

  async logout(provider: string): Promise<void> { this.connections[provider] = "none"; }

  async setKey(provider: string): Promise<void> { this.connections[provider] = "key"; }
}

const controls = new WeakMap<OctaveWorld, FakeControl>();

/** Branche de faux réglages sur le moteur du scénario, avant l'ouverture de la page. */
export function bindControl(world: OctaveWorld, model: string, connections: Record<string, Connection>): FakeControl {
  const control = new FakeControl(world, model, connections);
  world.engine.hub.bindControl(control);
  controls.set(world, control);
  return control;
}

export function controlOf(world: OctaveWorld): FakeControl {
  const control = controls.get(world);
  if (!control) throw new Error("Aucun réglage du moteur : ajoutez l'étape qui le prépare.");
  return control;
}

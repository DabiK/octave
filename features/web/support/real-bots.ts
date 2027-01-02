// Le vrai service des bots (gui/server/bots.ts) derrière la page : vraie base, vraie route `/api/bots`, vrais liens. Seuls ses moteurs
// sont ceux des scénarios, et le modèle des passages répond toujours qu'il n'y a rien à changer.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { After } from "@cucumber/cucumber";
import { fakeGoogle, giveGoogleApp } from "../../../tools/plugins/google-fixture.ts";
import { fakeJira } from "../../../tools/plugins/jira-fixture.ts";
import { TestVault } from "../../../tools/plugins/test-vault.ts";
import { vendor } from "../../../tools/plugins/vendor-fixture.ts";
import { Bots } from "../../../gui/server/bots.ts";
import { BotStore } from "../../../src/bot/store.ts";
import type { FakeEngine } from "./fake-engine.ts";
import { homeLauncher } from "./home-launcher.ts";
import type { OctaveWorld } from "./world.ts";

interface Launched { directory: string; engine: FakeEngine; ended(requested: boolean): void }

export class RealBots {
  /** Raison donnée par les prochains lancements, tant que le scénario ne la retire pas. */
  refusal?: string;
  private readonly service: Bots;
  private readonly launched: Launched[] = [];
  /** Le coffre du système, que la personne peut refuser d'ouvrir. */
  readonly vault = new TestVault();

  private readonly settings: string;

  constructor(world: OctaveWorld) {
    const launcher = homeLauncher(world);
    this.settings = launcher.settings;
    this.service = new Bots({
      pluginVault: this.vault,
      // Une session ouverte à côté de la page, comme le lanceur les donne ; jamais celle d'un bot.
      pluginSessions: () => [...world.engines.values()].filter(engine => engine.access && !this.launched.some(row => row.engine === engine))
        .map(engine => ({ id: engine.log.identity.sessionId, name: "Voyage" })),
      settings: launcher.settings, tickMs: 50, retryMs: [1500, 1500], ask: async () => ({ text: '{"summary":"","operations":[]}' }),
      fetch: async () => { throw new Error("Aucun envoi réel dans un scénario."); },
      session: async () => { throw new Error("Aucune session lancée par un bot dans ces scénarios."); },
      launch: async (folder, flags, ended) => {
        if (this.refusal) throw new Error(this.refusal);
        const directory = flags[flags.indexOf("--bot") + 1]!, model = flags[flags.indexOf("--model") + 1]!;
        const id = await launcher.start({ folder, model }), engine = world.engines.get(id)!;
        // Le vrai moteur écrit sa session dans la base du bot dès son départ.
        this.write(directory, store => { store.setMeta("session", engine.log.identity.sessionId); store.setMeta("problem", undefined); });
        const row = { directory, engine, ended };
        this.launched.push(row);
        return { id, stop: async () => { await engine.close(); ended(true); } };
      },
    });
    const started = this.service.start();
    launcher.bots = async (request, connected) => { await started; return this.service.request(request, connected); };
  }

  /** Lancements du bot, du premier au dernier. */
  private of(name: string): Launched[] {
    return this.launched.filter(row => this.write(row.directory, store => store.settings.name) === name);
  }
  launches(name: string): number { return this.of(name).length; }
  session(name: string): string | undefined { return this.of(name).at(-1)?.engine.log.identity.sessionId; }
  /** Le moteur du bot sort sans qu'on le lui demande. */
  async crash(name: string): Promise<void> {
    const row = this.of(name).at(-1)!;
    await row.engine.crash();
    row.ended(false);
  }
  /** La personne change de modèle depuis la conversation : le moteur le garde aussitôt dans les réglages du bot. */
  configured(name: string, model: string): void { this.write(this.of(name).at(-1)!.directory, store => { store.saveSettings({ ...store.settings, model }); }); }

  /** Le moteur tourne, mais son modèle lui est refusé : il le dit au service et garde la conversation. */
  unavailable(name: string, problem: string): void { this.write(this.of(name).at(-1)!.directory, store => store.setMeta("problem", problem)); }

  /** Le bot a déjà beaucoup à dire. */
  announce(name: string, count: number): void { this.write(this.of(name).at(-1)!.directory, store => { for (let i = 1; i <= count; i++) store.notify("message", `Nouvelle ${i}`, ""); }); }

  private write<T>(directory: string, work: (store: BotStore) => T): T {
    const store = new BotStore(directory);
    try { return work(store); } finally { store.close(); }
  }
  private jira?: ReturnType<typeof fakeJira>;
  simulateJira() { return this.jira ??= fakeJira(); }
  private google?: ReturnType<typeof fakeGoogle>;
  /** Octave a son app Google, et Google est fictif : aucun scénario ne joint le vrai. */
  simulateGoogle() {
    if (!this.google) { giveGoogleApp(this.settings); this.google = fakeGoogle(); }
    return this.google;
  }
  private editor?: Awaited<ReturnType<typeof vendor>> & { restore(): void };
  /** Un éditeur fictif, à son adresse locale et à la place d'Exa et de GitHub : aucun scénario ne joint un vrai service. */
  async simulateVendor() {
    if (this.editor) return this.editor;
    const demo = await vendor(), original = globalThis.fetch;
    globalThis.fetch = (input, init) => original(/^https:\/\/(mcp\.exa\.ai|api\.githubcopilot\.com)\//.test(String(input)) ? demo.url : input, init);
    return this.editor = { ...demo, restore: () => { globalThis.fetch = original; } };
  }
  /** Les serveurs gardés dans le profil, tels que le service les relit. */
  async saved(): Promise<string[]> {
    const { plugins } = await this.service.request({ action: "plugins", bot: "profile" }) as { plugins: { id: string; mcp?: object }[] };
    return plugins.filter(plugin => plugin.mcp).map(plugin => plugin.id);
  }
  /** Des réglages qu'aucune clé n'ouvre, posés avant que le service ne les lise. */
  damage(): void {
    const directory = join(this.settings, "plugins");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(directory, "plugins.enc"), "x".repeat(100), { mode: 0o600 });
  }
  async close(): Promise<void> {
    try { await this.service.close(); this.service.release(); }
    finally { this.google?.close(); this.jira?.close(); this.editor?.restore(); this.editor?.close(); }
  }
}

const known = new WeakMap<OctaveWorld, RealBots>();
export const joinedBots = (world: OctaveWorld): RealBots | undefined => known.get(world);
export function realBots(world: OctaveWorld): RealBots {
  const existing = known.get(world);
  if (existing) return existing;
  if (world.gui) throw new Error("Le service des bots se branche avant l'ouverture de l'interface.");
  const bots = new RealBots(world);
  known.set(world, bots);
  world.contextOptions = { viewport: { width: 1440, height: 900 }, ...world.contextOptions };
  return bots;
}

After(async function (this: OctaveWorld) { await known.get(this)?.close(); });

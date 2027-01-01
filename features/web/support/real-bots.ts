// Le vrai service des bots (gui/server/bots.ts) derrière la page : vraie base, vraie route `/api/bots`, vrais liens. Seuls ses moteurs
// sont ceux des scénarios, et le modèle des passages répond toujours qu'il n'y a rien à changer.
import { After } from "@cucumber/cucumber";
import { fakeJira } from "../../../tools/plugins/jira-fixture.ts";
import { TestVault } from "../../../tools/plugins/test-vault.ts";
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

  constructor(world: OctaveWorld) {
    const launcher = homeLauncher(world);
    this.service = new Bots({
      pluginVault: new TestVault(),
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
    launcher.bots = async request => { await started; return this.service.request(request); };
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
  async close(): Promise<void> {
    try { await this.service.close(); this.service.release(); }
    finally { this.jira?.close(); }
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

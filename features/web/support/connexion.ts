// Relais entre la page et le moteur pour les scénarios de connexion : chaque WebSocket de la page passe par Playwright,
// qui peut la couper, refuser les essais suivants, perdre un envoi ou son accusé, et remettre des données forgées à la page.
import type { Page, WebSocketRoute } from "playwright";
import type { FakeSession } from "./fake-engine.ts";
import type { OctaveWorld } from "./world.ts";

/** Une connexion de la page relayée vers le vrai moteur. */
interface Connection { page: WebSocketRoute; engine: WebSocketRoute; cut: boolean; muted: boolean }
/** Sort du prochain message envoyé par la page : perdu avant le moteur, ou remis au moteur mais coupé avant l'accusé. */
type SendFate = "lost" | "arrived";

export class EngineRelay {
  private reachable = true;
  private current?: Connection;
  private nextSend?: SendFate;
  private awaitedAck?: string;
  /** Version du protocole annoncée à la page sur les prochaines connexions, à la place de celle du moteur. */
  private protocol?: number;
  /** Widgets renvoyés par le moteur et retenus avant la page, par titre ; absent, ils passent. */
  private heldWidgets?: Map<string, string | Buffer>;
  /** Retard, en millisecondes, de tout ce qui suit la poignée de main du moteur. */
  private lag = 0;

  /** Installe le relais sur l'onglet avant le chargement de la page (préparation `beforeOpen`). */
  async install(page: Page, engineUrl: string): Promise<void> {
    await page.routeWebSocket(url => url.href.startsWith(engineUrl), route => this.connect(route));
  }

  private async connect(route: WebSocketRoute): Promise<void> {
    // Moteur injoignable : l'essai de la page échoue aussitôt, comme une connexion refusée.
    if (!this.reachable) { await route.close(); return; }
    const connection: Connection = { page: route, engine: route.connectToServer(), cut: false, muted: false };
    this.current = connection;
    route.onMessage(message => this.fromPage(connection, message));
    connection.engine.onMessage(message => this.fromEngine(connection, message));
  }

  private fromPage(connection: Connection, message: string | Buffer): void {
    if (connection.cut) return;
    const command = parse(message);
    if ((command?.type === "send" || command?.type === "send_files") && this.nextSend) {
      const fate = this.nextSend;
      this.nextSend = undefined;
      if (fate === "lost") { void this.close(connection); return; }
      // Remis au moteur ; plus rien n'arrive à la page, et la connexion tombe à l'accusé du moteur.
      connection.muted = true;
      this.awaitedAck = String(command.id);
    }
    connection.engine.send(message);
  }

  private fromEngine(connection: Connection, message: string | Buffer): void {
    if (connection.cut) return;
    const frame = parse(message);
    if (connection.muted) {
      if (frame?.type === "ack" && frame.id === this.awaitedAck) { this.awaitedAck = undefined; void this.close(connection); }
      return;
    }
    if (frame?.type === "hello" && this.protocol !== undefined) { connection.page.send(JSON.stringify({ ...frame, protocol: this.protocol })); return; }
    if (this.heldWidgets && frame?.type === "widget" && frame.op === "open") {
      this.heldWidgets.set((frame.widget as { title: string }).title, message);
      return;
    }
    if (this.lag && frame?.type !== "hello") { setTimeout(() => { if (!connection.cut) connection.page.send(message); }, this.lag); return; }
    connection.page.send(message);
  }

  private async close(connection: Connection): Promise<void> {
    connection.cut = true;
    if (this.current === connection) this.current = undefined;
    // Sans code de fermeture : la page relaie la fermeture à son WebSocket natif, qui refuse 1001.
    await Promise.all([connection.engine.close(), connection.page.close()]);
  }

  /** Coupe la connexion ouverte et refuse les essais suivants jusqu'à `restore`. */
  async cut(): Promise<void> {
    this.reachable = false;
    if (this.current) await this.close(this.current);
  }

  /** Laisse passer le prochain essai de la page. */
  restore(): void { this.reachable = true; }

  /** Coupe la connexion ouverte ; le moteur reste joignable pour l'essai suivant. */
  async drop(): Promise<void> {
    if (this.current) await this.close(this.current);
  }

  /** Le prochain message de la page se perd en route, puis la connexion tombe. */
  loseNextSend(): void { this.nextSend = "lost"; }

  /** Le prochain message de la page arrive au moteur, mais la connexion tombe avant que la page n'en reçoive l'accusé. */
  cutAfterNextSend(): void { this.nextSend = "arrived"; }

  /** Les prochaines connexions annoncent cette version du protocole à la page. */
  announceProtocol(version: number): void { this.protocol = version; }

  /** Le moteur met du temps à relire la session après sa poignée de main : la page se dessine entre les deux. */
  slowReplay(): void { this.lag = 400; }

  /** Retient les widgets que le moteur envoie, jusqu'à leur remise un par un : la page peut se dessiner entre deux. */
  holdWidgets(): void { this.heldWidgets = new Map(); }

  /** Vrai quand le moteur a renvoyé ce widget et que la page ne l'a pas encore reçu. */
  holdsWidget(title: string): boolean { return this.heldWidgets?.has(title) === true; }

  /** Remet à la page un widget retenu, tel que le moteur l'a envoyé. */
  releaseWidget(title: string): void {
    const message = this.heldWidgets?.get(title);
    if (message === undefined) throw new Error(`Aucun widget « ${title} » retenu.`);
    this.heldWidgets!.delete(title);
    this.inject([message]);
  }

  /** Remet à la page, sur la connexion ouverte, des données telles quelles. */
  inject(messages: (string | Buffer)[]): void {
    const connection = this.current;
    if (!connection) throw new Error("Aucune connexion ouverte avec la page.");
    for (const message of messages) connection.page.send(message);
  }
}

function parse(message: string | Buffer): Record<string, unknown> | undefined {
  if (typeof message !== "string") return undefined;
  try {
    const value: unknown = JSON.parse(message);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

const relays = new WeakMap<OctaveWorld, EngineRelay>();

/** Relais du scénario, installé à la préparation de l'onglet ; à demander avant l'ouverture de l'interface. */
export function engineRelay(world: OctaveWorld): EngineRelay {
  let relay = relays.get(world);
  if (!relay) {
    if (world.page) throw new Error("Le relais de la connexion s'installe avant l'ouverture de l'interface.");
    const created = relay = new EngineRelay();
    const previous = world.beforeOpen;
    world.beforeOpen = async page => {
      await previous?.(page);
      await created.install(page, world.engine.access!.url);
    };
    relays.set(world, relay);
  }
  return relay;
}

/** Comme le vrai moteur, le faux enregistre chaque demande admise : la relecture du journal en garde la trace. */
export function recordRequests(world: OctaveWorld): void {
  const admit = ((id: string, prompt: string, lookupOnly = false) => lookupOnly ? undefined : { duplicate: false, row: { key: id, prompt } }) as unknown as FakeSession["admit"];
  world.engine.bind({ admit });
}

/** Données que la page doit écarter sans casser : JSON illisible, type inconnu, formes invalides, binaire, et des
 * messages bien formés mais d'un genre que la page ne connaît pas. */
export const unreadableData: (string | Buffer)[] = [
  "{",
  JSON.stringify({ type: "telemetry", payload: 1 }),
  JSON.stringify({ type: "event", event: { seq: "x", type: "turn_started" } }),
  JSON.stringify({ type: "result", ok: true }),
  JSON.stringify([1, 2]),
  Buffer.from([1, 2]),
  JSON.stringify({ type: "trace", event: { type: "futur", agentId: "main", valeur: 1 } }),
  JSON.stringify({ type: "agent", agentId: "main", event: { type: "futur" } }),
];

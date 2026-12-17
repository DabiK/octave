// Réorientations reçues par le faux moteur pendant un tour (`steer`) : gardées dans l'ordre d'arrivée,
// puis lues par l'agent quand le scénario le décide, comme la session réelle à sa prochaine décision.
import { runPrompt } from "../../../src/agent-run.ts";
import type { FakeEngine } from "./fake-engine.ts";
import type { OctaveWorld } from "./world.ts";

export class SteerInbox {
  /** Textes acceptés par le moteur et pas encore lus par l'agent. */
  readonly unread: string[] = [];
  private readonly engine: FakeEngine;

  constructor(engine: FakeEngine) {
    this.engine = engine;
    // `bind` remplace les capacités déjà rattachées : une étape qui en rattache d'autres vient avant celle-ci.
    engine.bind({ steer: (text: string) => { this.unread.push(text); } });
  }

  /** L'agent lit la plus ancienne réorientation reçue : le journal la publie comme message de l'utilisateur. */
  readNext(): string {
    const text = this.unread.shift();
    if (text === undefined) throw new Error("Aucune réorientation reçue à lire.");
    this.engine.userMessage(text);
    return text;
  }

  /** L'agent lit une réorientation envoyée par un autre client du moteur. */
  readFromElsewhere(text: string): void { this.engine.userMessage(text); }

  /**
   * Fin du tour par le vrai `runPrompt` de la session, sur un agent réduit à sa file de réorientations :
   * une réorientation encore non lue fait échouer le tour (`AgentRunError`), sinon `answer` est rendue.
   * Comme la session, la file est vidée à la fin du tour.
   */
  async finishTurn(answer: string): Promise<string> {
    const agent = {
      prompt: async () => {},
      hasQueuedMessages: () => this.unread.length > 0,
      state: { messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: answer }] }] },
    };
    try { return await runPrompt(agent as never, ""); }
    finally { this.unread.length = 0; }
  }
}

const inboxes = new WeakMap<OctaveWorld, SteerInbox>();

/** Boîte des réorientations du scénario, rattachée au faux moteur au premier appel. */
export function steerInbox(world: OctaveWorld): SteerInbox {
  let inbox = inboxes.get(world);
  if (!inbox) inboxes.set(world, inbox = new SteerInbox(world.engine));
  return inbox;
}

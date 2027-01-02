// Canal des questions d'un agent (`user.ask`) : le vrai UserChannel, rattaché à la session du faux moteur.
// Le tour scripté pose ses questions par ce canal ; la page y répond par le moteur, comme une vraie session.
import { UserChannel } from "../../../src/user-channel.ts";
import type { FakeEngine } from "./fake-engine.ts";
import type { OctaveWorld } from "./world.ts";

export class QuestionDesk {
  readonly channel = new UserChannel();
  private readonly ids = new Map<string, string>();
  private readonly signal = new AbortController().signal;

  constructor(engine: FakeEngine) {
    // Les réponses de la page passent par la session : le moteur refuse une réponse hors d'un tour en cours.
    // `bind` s'ajoute aux capacités déjà rattachées par d'autres étapes.
    engine.bind({ user: this.channel });
  }

  /** Pose une question pendant le tour ; son identifiant reste connu par son texte. */
  ask(text: string, options: string[] = []): string {
    const id = this.channel.handle({ type: "user.ask", text, options }, this.signal) as string;
    this.ids.set(text, id);
    return id;
  }

  /** Propose un serveur comme `plugins.propose` ; son identifiant reste connu par la première ligne de la question. */
  propose(server: string, reason?: string): string {
    const id = this.channel.propose(server, reason), title = this.channel.pending().at(-1)!.text.split("\n")[0]!;
    this.ids.set(title, id);
    return title;
  }

  /** Attend la réponse transmise par la page (option choisie ou réponse libre). */
  wait(text: string): Promise<string> {
    return this.channel.handle({ type: "user.wait", id: this.id(text) }, this.signal) as Promise<string>;
  }

  /** Message d'avancement de l'agent, publié dans le fil (`user.notify`). */
  notify(text: string): void { this.channel.handle({ type: "user.notify", text }, this.signal); }

  /** Réponse venue d'un autre client du moteur (terminal attaché, autre onglet). */
  answerElsewhere(text: string, answer: string): void { this.channel.answer(this.id(text), answer); }

  /** Fin du tour : les questions encore ouvertes expirent. */
  expireAll(): void { this.channel.clear(); }

  private id(text: string): string {
    const id = this.ids.get(text);
    if (!id) throw new Error(`Question jamais posée : ${text}`);
    return id;
  }
}

const desks = new WeakMap<OctaveWorld, QuestionDesk>();

/** Canal des questions du scénario, rattaché au faux moteur au premier appel. */
export function questionDesk(world: OctaveWorld): QuestionDesk {
  let desk = desks.get(world);
  if (!desk) desks.set(world, desk = new QuestionDesk(world.engine));
  return desk;
}

/** Fin du scénario : une attente de réponse encore ouverte se termine avant la fermeture du moteur. */
export function releaseQuestions(world: OctaveWorld): void { desks.get(world)?.expireAll(); }

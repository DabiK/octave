// Coordination simulée pour la vue Lots : lots, espaces, droits, messages, progressions et rappels de l'équipe,
// rendus au hub sous la forme que la session réelle donne. Les temps relatifs se calculent à chaque lecture.
import type { Coordination } from "../../../src/engine/protocol.ts";
import type { FakeEngine } from "./fake-engine.ts";

type Lot = Coordination["lots"][number]["lots"][number];
type Right = "read" | "append" | "write";
type Reminder = { id: string; message: string; kind: string; minutes?: number; dueAt?: number; space?: string; lot?: string };

export class FakeCoordination {
  private readonly workers = new Map<string, string>();
  private readonly lots = new Map<string, Lot[]>();
  private readonly spaces = new Map<string, number>();
  private readonly access = new Map<string, Record<string, Right>>();
  private readonly messages: { from: string; to: string; text: string; ageMs: number }[] = [];
  private readonly progress = new Map<string, string>();
  private readonly reminders = new Map<string, Reminder[]>();
  private readonly engine: FakeEngine;

  constructor(engine: FakeEngine) { this.engine = engine; }

  /** Identifiant d'un agent par son nom : « session » est le principal ; un worker inconnu est admis par la session. */
  agent(name: string): string {
    if (name === "session") return "main";
    let id = this.workers.get(name);
    if (!id) {
      id = `child:${this.workers.size + 1}`;
      this.workers.set(name, id);
      this.engine.trace({ type: "child_admitted", agentId: id, parentAgentId: "main", depth: 1, name, kind: "spawn",
        model: "openai/gpt-essai", objective: `Mission de ${name}` } as never);
    }
    return id;
  }

  addLot(table: string, lot: { id: string; title?: string; owner?: string; version: number }): void {
    const owner = lot.owner ? this.agent(lot.owner) : null;
    const rows = this.lots.get(table) ?? [];
    rows.push({ id: lot.id, version: lot.version, owner, state: owner ? "reserved" : "available", ...(lot.title ? { title: lot.title } : {}) } as Lot);
    this.lots.set(table, rows);
  }

  addSpace(name: string, version: number): void { this.spaces.set(name, version); }

  grant(worker: string, space: string, right: Right): void {
    const id = this.agent(worker);
    this.access.set(id, { ...this.access.get(id), [space]: right });
  }

  send(from: string, to: string, text: string, ageMs: number): void { this.messages.push({ from: this.agent(from), to: this.agent(to), text, ageMs }); }

  report(worker: string, text: string): void { this.progress.set(this.agent(worker), text); }

  remind(owner: string, reminder: Omit<Reminder, "id">): void {
    const id = this.agent(owner), rows = this.reminders.get(id) ?? [];
    rows.push({ id: `rappel-${rows.length + 1}`, ...reminder });
    this.reminders.set(id, rows);
  }

  /** Vue lue par le hub à chaque relecture de la page : minutes restantes et dates de réception relatives à l'instant. */
  read(): Coordination {
    const now = Date.now();
    return {
      spaces: [...this.spaces].map(([name, version]) => ({ name, version })),
      lots: [...this.lots].map(([name, lots]) => ({ name, lots: lots.map(lot => ({ ...lot })) })),
      access: Object.fromEntries([...this.access].map(([agent, rights]) => [agent, { ...rights }])),
      messages: this.messages.map((message, index) => ({ seq: index + 1, from: message.from, to: message.to, text: message.text,
        receivedAt: new Date(now - message.ageMs).toISOString() })),
      progress: Object.fromEntries(this.progress),
      reminders: Object.fromEntries([...this.reminders].map(([agent, rows]) => [agent, rows.map(({ dueAt, ...row }) =>
        dueAt === undefined ? row : { ...row, minutes: Math.max(0, dueAt - now) / 60_000 })])),
    } as Coordination;
  }
}

const fakes = new WeakMap<FakeEngine, FakeCoordination>();

/** Coordination simulée du faux moteur du scénario, branchée sur son hub au premier appel. */
export function coordinationOf(engine: FakeEngine): FakeCoordination {
  let coordination = fakes.get(engine);
  if (!coordination) {
    const created = new FakeCoordination(engine);
    engine.hub.bindCoordination(() => created.read());
    fakes.set(engine, created);
    coordination = created;
  }
  return coordination;
}

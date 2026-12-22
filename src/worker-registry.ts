import { AgentRunError } from "./agent-run.ts";
import type { TeamMember } from "./team-mailbox.ts";
import type { Worker } from "./worker.ts";

export class WorkerRegistry {
  private readonly workers = new Map<string, Worker>();
  private admissions = 0;

  get(id: string) { return this.workers.get(id); }
  values() { return this.workers.values(); }
  direct(parentId: string) { return [...this.values()].filter(worker => worker.parentId === parentId); }
  resetAdmissions() { this.admissions = 0; }
  add(worker: Worker) { this.workers.set(worker.id, worker); this.admissions++; }
  delete(id: string) { this.workers.delete(id); }
  clear() { this.workers.clear(); }

  check(name: unknown, parentId: string, { children, concurrent }: { children: number; concurrent: number }) {
    if (typeof name !== "string" || !/^[\w-]{1,64}$/.test(name)) throw new AgentRunError("Child agent names must be 1 to 64 characters long and contain only ASCII letters, digits, _ or -.");
    if (this.direct(parentId).some(worker => worker.name === name)) throw new AgentRunError("Child agent name already in use, possibly assigned automatically to a worker started without a name. Choose another name.");
    if (this.admissions >= children) throw new AgentRunError(`Reached the limit of ${children} child agents per request (OCTAVE_MAX_CHILDREN).`);
    if ([...this.values()].filter(worker => worker.status === "running" || worker.parked).length >= concurrent) {
      throw new AgentRunError(`Reached the limit of ${concurrent} concurrent child agents (OCTAVE_MAX_CONCURRENT_CHILDREN). Collect results before starting more.`);
    }
    return name;
  }

  target(selector: unknown, parentId: string): Worker {
    if (typeof selector !== "string") throw new AgentRunError("Invalid child agent ID.");
    const worker = this.get(selector) ?? this.direct(parentId).find(row => row.name === selector);
    if (!worker || worker.parentId !== parentId) throw new AgentRunError(`Unknown child agent: ${selector}.`);
    return worker;
  }

  acknowledge(parentId: string, handoffs: object) {
    for (const [id, handoff] of Object.entries(handoffs)) {
      const worker = this.get(id);
      if (worker?.parentId === parentId) worker.acknowledge(handoff);
    }
  }

  teamPeers(owner?: Worker): TeamMember[] {
    const peers: TeamMember[] = [];
    const include = (worker: Worker) => {
      const brief = worker.assignment.teamBrief;
      if (brief !== undefined) peers.push({ id: worker.id, name: worker.name, status: worker.status, brief });
    };
    for (const child of this.direct(owner?.id ?? "main")) include(child);
    if (owner?.assignment.teamBrief === undefined) return peers;
    for (const sibling of this.direct(owner.parentId)) if (sibling !== owner) include(sibling);
    const parent = this.get(owner.parentId);
    if (parent) peers.push({ id: parent.id, name: parent.name, status: parent.status, brief: null });
    else if (owner.parentId === "main") peers.push({ id: "main", name: "main", status: "running", brief: null });
    return peers;
  }
}

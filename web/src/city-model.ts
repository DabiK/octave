import type { CityData } from "../../src/city-types.ts"

export type Cell = CityData["cells"][number]
export type Call = CityData["calls"][number]
export type Message = NonNullable<CityData["messages"]>[number]
export type Checkpoint = NonNullable<CityData["checkpoints"]>[number]
export type CityAgent = Omit<CityData["agents"][number], "calls" | "start"> & { start: number; cells: Cell[]; calls: Call[] }
export type Kind = "future" | "exec" | "think" | "wait" | "done" | "bad"
export type AgentState<A = CityAgent> = { k: Kind; label: string; since: number; awaited?: A[]; cell?: Cell }

export const DEFAULT_WINDOW = 1_000_000
export const DISPLAY = 4096
export const FLOOR_TOK = 3000
export const MAX_FLOORS = 6
export const SPACE_LIMIT = 1_048_576

export function sessionAgents(data: CityData): CityAgent[] {
  const request = data.convo.find((m) => m.who === "vous")
  return data.agents.map((a) => ({ ...a, start: a.start ?? Infinity,
    ...(a.id === "main" && request ? { objective: request.text, objLen: request.len } : {}),
    cells: data.cells.filter((c) => c.a === a.id), calls: data.calls.filter((c) => c.a === a.id) }))
}

export function stateAt<A extends CityAgent>(a: A, t: number, agents: readonly A[]): AgentState<A> {
  if (a.start > t) return { k: "future", label: "", since: 0 }
  if (a.end != null && a.end <= t)
    return a.status === "done"
      ? { k: "done", label: "a remis son travail", since: a.end }
      : { k: "bad", label: a.status === "cancelled" ? "interrompu par Ctrl+C" : "a échoué", since: a.end }
  const cell = a.cells.find((c) => c.s <= t && t < c.e)
  const live = agents.filter((k) => k.parent === a.id && k.start <= t && (k.end == null || k.end > t))
  if (cell && live.length) return { k: "wait", label: "attend " + live.map((k) => k.name).join(" et "), since: Math.max(cell.s, ...live.map((k) => k.start)), awaited: live, cell }
  if (cell) return { k: "exec", label: cell.label, since: cell.s, cell }
  const call = a.calls.find((c) => c.s <= t && t < c.e)
  if (call) return { k: "think", label: "réfléchit", since: call.s }
  const prev = [...a.cells, ...a.calls].filter((c) => c.e <= t).reduce((m, c) => Math.max(m, c.e), a.start)
  return { k: "think", label: "prépare la suite", since: prev }
}

const promptTokens = (u: NonNullable<Call["u"]>) => u.input + u.cacheRead + u.cacheWrite

export function contextAt(a: CityAgent, t: number) {
  if (a.start > t) return { tokens: 0, estimated: true }
  const usage = a.calls.findLast((c) => c.s <= t)?.u
  if (usage) return { tokens: promptTokens(usage), estimated: false }
  let chars = a.objLen ?? a.objective.length
  for (const c of a.cells) {
    if (c.s > t) continue
    chars += c.len + Math.min(DISPLAY, c.out) * Math.max(0, Math.min(1, (t - c.s) / Math.max(1, c.e - c.s)))
  }
  return { tokens: chars / 4, estimated: true }
}

export const floors = (tokens: number) => Math.min(MAX_FLOORS, tokens / FLOOR_TOK)
export const windowOf = (data: Pick<CityData, "window">) => data.window ?? DEFAULT_WINDOW
export const contextRatio = (tokens: number, data: Pick<CityData, "window">) => tokens / windowOf(data)

export type CacheState = { total: number; cached: number; share: number; calls: number; sample: boolean }
export function cacheAt(a: CityAgent, t: number, example: boolean): CacheState | undefined {
  const calls = a.calls.filter((c) => c.s <= t)
  const last = calls.at(-1), u = last?.u
  if (!u && !example && (last || !a.calls.some((c) => c.u))) return
  const total = u ? promptTokens(u) : last ? contextAt(a, last.s).tokens : 0
  const prev = calls.at(-2)
  const cached = u ? u.cacheRead : prev ? Math.min(total, contextAt(a, prev.e).tokens) : 0
  return { total, cached, share: total ? cached / total : 0, calls: calls.length, sample: !u && example }
}

export function costAt(a: CityAgent, t: number) {
  const costs = a.calls.flatMap((c) => c.e <= t && c.u?.cost ? [c.u.cost] : [])
  if (!costs.length) return
  return { total: costs.reduce((total, c) => total + c.total, 0), totalFromProvider: costs.every((c) => c.totalFromProvider) }
}

export const harvested = (a: CityAgent, t: number) => a.parent != null && a.end != null && a.end <= t

export function gardenAt(a: CityAgent, t: number) {
  const names: { n: string; k: "v" | "f"; t: number }[] = [], seen = new Set<string>()
  const snapshot = harvested(a, t) && a.variables !== undefined ? new Set(a.variables) : null
  for (const c of [...a.cells].sort((p, q) => p.e - q.e)) {
    if (c.e > t || c.status !== "ok") continue
    for (const [n, k] of c.vars) {
      if (seen.has(n) || (snapshot && !snapshot.has(n))) continue
      seen.add(n)
      names.push({ n, k, t: c.e })
    }
  }
  return { names, other: snapshot ? snapshot.size - names.length : 0 }
}

export const roadAgents = <A extends CityAgent>(agents: readonly A[]) => agents.filter((a) => a.parent && a.kind !== "fork")

export function annexesFrom(data: CityData, agents = sessionAgents(data)) {
  return agents.flatMap((a) => {
    const parent = agents.find((p) => p.id === a.parent)
    if (a.kind !== "fork" || !parent) return []
    const checkpoint = a.base === undefined ? undefined : data.checkpoints?.findLast((c) => c.name === a.base && c.agent === parent.id && c.t <= a.start)
    const baseTime = checkpoint?.t ?? a.start
    return [{ id: a.id, name: a.name, parent: parent.id, start: a.start, end: a.end ?? Infinity, baseTime,
      at: checkpoint?.name, inherited: contextAt(parent, baseTime).tokens, sample: false as const }]
  })
}

export type Right = "read" | "append" | "write"
type Commit = { t: number; a: string; bytes?: number; version?: number; cell?: string }
export type Space = { name: string; rights: Record<string, Right>; commits: Commit[] }

export function spacesFrom(data: CityData): Space[] {
  const spaces = new Map<string, Space>()
  const space = (name: string) => {
    let sp = spaces.get(name)
    if (!sp) { sp = { name, rights: Object.create(null), commits: [] }; spaces.set(name, sp) }
    return sp
  }
  for (const a of data.agents) for (const [name, right] of Object.entries(a.access ?? {})) space(name).rights[a.id] = right
  for (const c of data.shared ?? []) for (const name of c.spaces) {
    space(name).commits.push({ t: c.t, a: c.agent, bytes: c.bytes?.[name], version: c.versions[name], cell: c.cell })
  }
  return [...spaces.values()]
}

export const isLive = (start: number, end: number | null, t: number) => start <= t && t < (end ?? Infinity)

export function spaceAt(sp: Space, t: number) {
  const done = sp.commits.filter((c) => c.t <= t), last = done.at(-1), bytes = last ? last.bytes : 0
  return { version: last?.version ?? done.length, bytes, ratio: (bytes ?? 0) / SPACE_LIMIT, last }
}

export const messagesAt = <M extends Pick<Message, "t" | "from" | "to">>(messages: readonly M[], t: number, agent?: string) =>
  messages.filter((m) => m.t <= t && (agent === undefined || m.from === agent || m.to === agent))

export function exampleFlags(data: CityData) {
  return {
    messages: data.messages === undefined, notes: data.messages === undefined,
    forks: data.checkpoints === undefined && !data.agents.some((a) => a.kind !== undefined),
    checkpoints: data.checkpoints === undefined && !data.agents.some((a) => a.kind !== undefined),
    spaces: data.shared === undefined && !data.agents.some((a) => a.access !== undefined),
    cache: !data.calls.some((c) => c.u !== undefined), diff: true,
  }
}

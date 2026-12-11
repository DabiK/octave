import legacy from "./sessions/d98a684f.json"
import team from "./sessions/e9a22442.json"
import * as model from "./city-model"
import type { CityData } from "../../src/city-types.ts"
import type { AgentState as State, CityAgent, Checkpoint, Message, Space } from "./city-model"

export { DISPLAY, FLOOR_TOK, MAX_FLOORS, SPACE_LIMIT, costAt, harvested, messagesAt, roadAgents, spaceAt } from "./city-model"
export type { CacheState, Cell, Kind, Right } from "./city-model"
import type { CacheState, Cell, Kind, Right } from "./city-model"

export type Role = "hall" | "search" | "dev" | "review" | "house"
export type Agent = CityAgent & { kids: string[]; depth: number; role: Role }
export type AgentState = State<Agent>
const D = (new URLSearchParams(location.search).get("session") === legacy.session ? legacy : team) as unknown as CityData

export const SESSION = { id: D.session, date: D.date, model: D.model }
export const LEGACY = D.session === legacy.session
export const END = D.end
export const CANCEL = D.cancelAt ?? Infinity
export const USER_MSG = D.convo[0]
export const EXAMPLE = model.exampleFlags(D)
export const WINDOW = model.windowOf(D)
export const WINDOW_SOURCE = D.windowSource

/* Rôle lu dans le nom : c'est une déduction, marquée comme telle dans la fiche. */
function roleOf(id: string, name: string): Role {
  if (id === "main") return "hall"
  if (/search|find|explor|research|recherche|scout/i.test(name)) return "search"
  if (/review|relect|audit|check|verif|qa/i.test(name)) return "review"
  if (/dev|code|fix|impl|build|write/i.test(name)) return "dev"
  return "house"
}
export const ROLE_NAME: Record<Role, string> = { hall: "Principal", search: "Recherche", dev: "Développement", review: "Relecture", house: "Agent" }
export const BUILDING_NAME: Record<Role, string> = { hall: "la mairie", search: "la bibliothèque", dev: "l'atelier", review: "la tour de guet", house: "une maison" }

export const AGENTS: Agent[] = model.sessionAgents(D).map((a) => ({ ...a, kids: [], depth: 0, role: roleOf(a.id, a.name) }))
export const byId: Record<string, Agent> = Object.fromEntries(AGENTS.map((a) => [a.id, a]))
for (const a of AGENTS) {
  a.kids = AGENTS.filter((k) => k.parent === a.id).map((k) => k.id)
  a.depth = a.parent ? byId[a.parent].depth + 1 : 0
}

/* Ordre de lecture : arbre en profondeur, enfants par heure de départ. */
export const ORDER: Agent[] = []
;(function walk(id: string) {
  ORDER.push(byId[id])
  byId[id].kids.map((k) => byId[k]).sort((x, y) => x.start - y.start).forEach((k) => walk(k.id))
})("main")

/* ---------- état à l'instant t ---------- */
export const stateAt = (a: Agent, t: number) => model.stateAt(a, t, AGENTS)
export const KIND_NAME: Record<Kind, string> = { future: "", exec: "travaille", think: "réfléchit", wait: "attend", done: "a remis", bad: "interrompu" }
export const KIND_COLOR: Record<Kind, string> = { future: "var(--muted-foreground)", exec: "var(--work)", think: "var(--think)", wait: "var(--wait)", done: "var(--done)", bad: "var(--alert)" }

/* ---------- santé ---------- */
export const contextAt = model.contextAt
export const ctxAt = (a: Agent, t: number) => contextAt(a, t).tokens
export const floorsAt = (a: Agent, t: number) => model.floors(ctxAt(a, t))
export const gardenSummary = model.gardenAt
export const gardenAt = (a: Agent, t: number) => gardenSummary(a, t).names
export const errorsAt = (t: number) => AGENTS.flatMap((a) => a.cells.filter((c) => c.err && c.e <= t && c.e < CANCEL))
export const tok = (n: number) => (n < 1000 ? "< 1 k" : n < 10000 ? (n / 1000).toFixed(1).replace(".", ",") + " k" : Math.round(n / 1000) + " k")
export const pct = (n: number) => { const p = model.contextRatio(n, D) * 100; return (p < 0.1 ? "< 0,1" : p.toFixed(p < 10 ? 1 : 0).replace(".", ",")) + " %" }
/* Pendant la session : seuls les agents encore en vie comptent. Une fois la session finie : le pic, annoncé comme tel. */
export function healthAt(t: number) {
  const over = t >= Math.min(CANCEL, END)
  const pool = AGENTS.filter((a) => a.start <= t && (over || !(a.end != null && a.end <= t) || a.id === "main"))
  const heavy = pool.reduce<Agent | null>((m, a) => (!m || ctxAt(a, t) > ctxAt(m, t) ? a : m), null)
  const names = pool.reduce((n, a) => n + gardenAt(a, t).length, 0)
  const errs = errorsAt(t)
  const ratio = heavy ? model.contextRatio(ctxAt(heavy, t), D) : 0
  return { over, heavy, ctx: heavy ? ctxAt(heavy, t) : 0, ratio, names, errs, level: ratio > 0.85 ? "alert" : ratio > 0.6 ? "watch" : "ok" } as const
}

/* ---------- format ---------- */
export const fmt = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") }
export const dur = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + " s" : Math.floor(s / 60) + " min " + String(s % 60).padStart(2, "0") + " s" }
export const short = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1).trimEnd() + "…")

/* Remise : premier paragraphe, verdict à part quand la remise commence par un mot comme PASS. */
export function handin(a: Agent) {
  const lines = a.result.split("\n").map((l) => l.trim()).filter(Boolean)
  const first = lines[0] ?? ""
  const verdict = /^(PASS|FAIL|OK|KO)\b/.test(first) && first.length < 12 ? first : null
  const summary = verdict ? lines[1] ?? "" : first
  return { verdict, summary: summary.replace(/^Fichiers modifiés\s*:\s*/, ""), isFiles: /^Fichiers modifiés/.test(first), rest: lines.slice(verdict ? 2 : 1).join("\n") }
}
/* Mission : la phrase « Tu es … » ou l'objectif, sans le gabarit. */
export function missionLine(a: Agent) {
  if (a.id === "main") return a.objective
  const lines = a.objective.split("\n").map((l) => l.trim()).filter(Boolean)
  const obj = lines.find((l) => /^Objectif/i.test(l))
  return (obj ?? lines.find((l) => /Tu es/.test(l)) ?? lines[0] ?? "").replace(/^Objectif\s*:\s*/i, "")
}

/* ---------- vagues : agents lancés ensemble par le même parent ---------- */
export type Wave = { id: string; parent: string; agents: Agent[]; name: string | null; start: number }
export const WAVES: Wave[] = []
for (const p of AGENTS) {
  const kids = p.kids.map((k) => byId[k]).sort((x, y) => x.start - y.start)
  let cur: Wave | null = null
  for (const k of kids) {
    if (!cur || k.start - cur.agents[cur.agents.length - 1].start > 5000) {
      cur = { id: "w-" + k.id, parent: p.id, agents: [], name: null, start: k.start }
      WAVES.push(cur)
    }
    cur.agents.push(k)
  }
}
for (const w of WAVES) {
  if (w.agents.length < 2) continue
  const heads = w.agents.map((a) => a.name.split(/[-_]/)[0])
  w.name = heads.every((h) => h === heads[0]) ? heads[0] : null
}
export const waveOf = (id: string) => WAVES.find((w) => w.agents.some((a) => a.id === id))

/* ---------- couche d'exemple : rien de ceci n'est dans le journal ---------- */
const SAMPLE = {
  msgs: [
    { t: 205000, from: "child:3", to: "child:4", text: "Je prends la conformité à la spec ; prends la précision numérique." },
    { t: 262000, from: "child:4", to: "child:3", text: "pstdev perd 41 % sur [1e16, 1e16+2]. Je le classe en mineur, avec la preuve." },
    { t: 700000, from: "child:5", to: "main", text: "pstdev_scaled égale statistics.pstdev sur 2 000 cas. J'écris stats.py puis je relance les tests." },
    { t: 905000, from: "child:5", to: "main", text: "Tests verts (19). Je compare encore les cas limites avant de remettre." },
  ],
  /* Forks : seul le principal en ouvre (session.ts). Une branche reprend sa conversation et une copie de ses variables,
     depuis l'instant présent ou depuis un repère (task.checkpoint). Par défaut elle garde sa session fournisseur : même cache. */
  checkpoint: { name: "apres-revue", t: 395000 },
  forks: [
    { id: "fork:1", name: "piste-fsum", parent: "main", at: "apres-revue", start: 400000, end: 560000, own: 3200, names: ["fsum_pstdev", "cas", "ecart_max"], text: "math.fsum supprime l'écart sur [1e16, 1e16+2] ; 3 fois plus lent." },
    { id: "fork:2", name: "piste-echelle", parent: "main", at: "apres-revue", start: 401000, end: 700000, own: 5600, names: ["pstdev_scaled", "k", "rel", "cas"], text: "La mise à l'échelle tient sur les 2 000 cas ; rien de plus lent." },
  ],
  /* Espaces partagés : à la session, pas à un agent. Droits read / append / write accordés au lancement, retirés quand l'agent s'arrête.
     Limite : 1 Mio par espace (SHARED_LIMITS). */
  spaces: [
    { name: "revue", rights: { "child:3": "write", "child:4": "write", "child:5": "read", "fork:1": "read", "fork:2": "read" } as Record<string, Right>,
      commits: [{ t: 300000, a: "child:3", bytes: 6100 }, { t: 391000, a: "child:4", bytes: 15400 }] },
    { name: "cas-limites", rights: { "fork:1": "append", "fork:2": "append", "child:5": "append" } as Record<string, Right>,
      commits: [{ t: 470000, a: "fork:1", bytes: 143000 }, { t: 550000, a: "fork:1", bytes: 318000 }, { t: 630000, a: "fork:2", bytes: 534000 }, { t: 690000, a: "fork:2", bytes: 712000 }, { t: 800000, a: "child:5", bytes: 748000 }] },
  ],
  notes: [
    { t: 400500, text: "J'ouvre deux branches depuis le repère « apres-revue » : piste-fsum et piste-echelle. Elles déposent leurs cas dans cas-limites." },
    { t: 560500, text: "piste-fsum a remis : math.fsum supprime l'écart sur [1e16, 1e16+2], mais c'est 3 fois plus lent." },
    { t: 700500, text: "piste-echelle a remis : la mise à l'échelle tient sur les 2 000 cas. Je la confie à dev-fix." },
  ],
  diff: {
    d98a684f: [
      { a: "child:5", t: 885000, file: "mathkit/stats.py", plus: 21, minus: 7 },
      { a: "child:5", t: 905000, file: "tests/test_stats.py", plus: 14, minus: 0 },
    ],
    e9a22442: [{ a: "child:1", t: 268000, file: "audit-result.json" }],
  },
}

export type SampleFork = (typeof SAMPLE.forks)[number] & { sample: true; baseTime: number }
export type Fork = SampleFork | ReturnType<typeof model.annexesFrom>[number]
export type CityMessage = (Pick<Message, "t" | "from" | "to" | "text"> & { sample: true }) | (Message & { sample: false })
export const CHECKPOINTS: (Checkpoint & { sample: boolean })[] = EXAMPLE.checkpoints
  ? [{ ...SAMPLE.checkpoint, agent: "main", sample: true }]
  : (D.checkpoints ?? []).map((c) => ({ ...c, sample: false }))
const sampleCheckpoint = CHECKPOINTS.find((c) => c.sample)
export const FORKS: Fork[] = EXAMPLE.forks
  ? SAMPLE.forks.map((f) => ({ ...f, sample: true, baseTime: f.at === sampleCheckpoint?.name ? sampleCheckpoint.t : f.start }))
  : model.annexesFrom(D, AGENTS)
export const SPACES: Space[] = EXAMPLE.spaces ? SAMPLE.spaces : model.spacesFrom(D)
export const MESSAGES: CityMessage[] = EXAMPLE.messages
  ? SAMPLE.msgs.map((m) => ({ ...m, sample: true }))
  : (D.messages ?? []).map((m) => ({ ...m, sample: false }))
type FileExample = { a: string; t: number; file: string; plus?: number; minus?: number }
export const DIFFS: FileExample[] = EXAMPLE.diff ? (LEGACY ? SAMPLE.diff.d98a684f : SAMPLE.diff.e9a22442) : []
export const SAMPLE_LABELS = [
  EXAMPLE.forks && "branches", EXAMPLE.checkpoints && "repères", EXAMPLE.spaces && "halle",
  EXAMPLE.messages && "messages", EXAMPLE.notes && "notes du principal", EXAMPLE.cache && "cache", EXAMPLE.diff && "fichiers modifiés",
].filter(Boolean).join(", ")

export const HALL_ID = "hall"
export const forkById: Record<string, Fork> = Object.fromEntries(FORKS.map((f) => [f.id, f]))
export const isSampleId = (id: string) => id === HALL_ID ? EXAMPLE.spaces : forkById[id]?.sample === true
export const holderStart = (id: string) => byId[id]?.start ?? forkById[id]?.start ?? Infinity
export const holderEnd = (id: string) => byId[id] ? byId[id].end : forkById[id]?.end ?? null
export const holderName = (id: string) => byId[id]?.name ?? forkById[id]?.name ?? id
export const rightLive = (id: string, t: number) => model.isLive(holderStart(id), holderEnd(id), t)
export const HALL_START = Math.min(...SPACES.flatMap((sp) => [...Object.keys(sp.rights).map(holderStart), ...sp.commits.map((c) => c.t)]))

export const inheritedAt = (f: Fork) => f.sample ? ctxAt(byId[f.parent], f.baseTime) : f.inherited
export const forkState = (f: Fork, t: number): AgentState => !f.sample ? stateAt(byId[f.id], t)
  : t >= f.end ? { k: "done", label: "", since: f.end } : { k: (t - f.start) % 60000 < 38000 ? "exec" : "think", label: "", since: f.start }
export function forkCtx(f: Fork, t: number) {
  if (!f.sample) return Math.max(0, floorsAt(byId[f.id], t) - model.floors(f.inherited))
  return f.own * Math.max(0, Math.min(1, (t - f.start) / (f.end - f.start))) / model.FLOOR_TOK
}
export const RIGHT_NAME: Record<Right, string> = { read: "lecture", append: "ajout", write: "écriture" }
export const cacheAt = (a: Agent, t: number, sample: boolean) => model.cacheAt(a, t, sample && EXAMPLE.cache)
export const forkNames = (f: Fork, t: number) => f.sample
  ? [...gardenAt(byId[f.parent], f.baseTime).map((n) => ({ ...n, t: f.start })),
    ...f.names.map((n, j) => ({ n, k: "v" as const, t: f.start + ((j + 1) * (f.end - f.start)) / (f.names.length + 1) }))].filter((n) => n.t <= t)
  : gardenAt(byId[f.id], t)

/* Une branche d'exemple relit la copie héritée, puis fait un appel toutes les 30 s. */
export function forkCacheAt(f: Fork, t: number, sample: boolean): CacheState | undefined {
  if (!f.sample) return cacheAt(byId[f.id], t, sample)
  if (!sample || !EXAMPLE.cache || t < f.start) return
  const step = 30000, n = Math.floor((Math.min(t, f.end) - f.start) / step), at = f.start + n * step
  const inh = inheritedAt(f), total = inh + forkCtx(f, at) * model.FLOOR_TOK
  const cached = inh + (n ? forkCtx(f, at - step) * model.FLOOR_TOK : 0)
  return { total, cached, share: total ? cached / total : 0, calls: n + 1, sample: true }
}

/* ---------- fil de conversation ---------- */
export type FeedItem =
  | { kind: "user"; id: string; t: number; text: string }
  | { kind: "actions"; id: string; t: number; cells: Cell[] }
  | { kind: "delegate"; id: string; t: number; agents: Agent[] }
  | { kind: "handin"; id: string; t: number; agent: Agent }
  | { kind: "error"; id: string; t: number; cell: Cell }
  | { kind: "cancel"; id: string; t: number; pending: Agent[] }
  | { kind: "sample"; id: string; t: number; from: Agent; text: string }
  | { kind: "reply"; id: string; t: number; text: string }
  | { kind: "message"; id: string; t: number; from: string; text: string; delivered: number | null }

export const FEED: FeedItem[] = (() => {
  const items: FeedItem[] = []
  if (USER_MSG) items.push({ kind: "user", id: "u0", t: USER_MSG.t, text: USER_MSG.text })
  for (const w of WAVES.filter((w) => w.parent === "main")) items.push({ kind: "delegate", id: w.id, t: w.start, agents: w.agents })
  for (const a of AGENTS) if (a.parent === "main" && a.status === "done" && a.end != null) items.push({ kind: "handin", id: "h-" + a.id, t: a.end, agent: a })
  for (const c of byId.main.cells) if (c.err && c.e < CANCEL) items.push({ kind: "error", id: "e-" + c.id, t: c.e, cell: c })
  if (D.cancelAt !== null) items.push({ kind: "cancel", id: "cancel", t: D.cancelAt, pending: AGENTS.filter((a) => a.parent && a.status === "cancelled") })
  if (EXAMPLE.notes) for (const n of SAMPLE.notes) items.push({ kind: "sample", id: "n-" + n.t, t: n.t, from: byId.main, text: n.text })
  for (const m of MESSAGES.filter((m) => m.to === "main")) {
    if (m.sample) items.push({ kind: "sample", id: "s-" + m.t, t: m.t, from: byId[m.from], text: m.text })
    else items.push({ kind: "message", id: "m-" + m.seq, t: m.t, from: m.from, text: m.text, delivered: m.delivered })
  }
  if (!EXAMPLE.notes || !LEGACY) for (const [i, m] of D.convo.entries()) {
    if (m.who === "principal") items.push({ kind: "reply", id: "r-" + i, t: m.t, text: m.text })
  }
  /* Actions courantes du principal, regroupées entre deux événements. */
  const marks = items.map((i) => i.t).sort((a, b) => a - b)
  const plain = byId.main.cells.filter((c) => !/^délègue|^attend ses/.test(c.label))
  let group: Cell[] = []
  const flush = () => { if (group.length) items.push({ kind: "actions", id: "g-" + group[0].id, t: group[0].s, cells: group }); group = [] }
  for (const c of plain) {
    if (group.length && marks.some((m) => m > group[group.length - 1].s && m <= c.s)) flush()
    group.push(c)
  }
  flush()
  return items.sort((a, b) => a.t - b.t)
})()

/* repères du lecteur */
export const SAMPLE_MARKS = [
  ...(EXAMPLE.spaces && SPACES.length ? [HALL_START] : []),
  ...CHECKPOINTS.filter((c) => c.sample).map((c) => c.t),
  ...FORKS.flatMap((f) => f.sample ? [f.start, f.end] : []),
]
export const FIRST_FORK = FORKS.reduce<Fork | undefined>((first, f) => !first || f.start < first.start ? f : first, undefined)
export const MARKS = [
  ...CHECKPOINTS.filter((c) => !c.sample).map((c) => ({ t: c.t, k: "checkpoint" as const })),
  ...AGENTS.filter((a) => a.parent).map((a) => ({ t: a.start, k: "start" as const })),
  ...AGENTS.filter((a) => a.parent && a.end != null && a.status === "done").map((a) => ({ t: a.end as number, k: "done" as const })),
  ...byId.main.cells.filter((c) => c.err && c.e < CANCEL).map((c) => ({ t: c.e, k: "alert" as const })),
  ...(D.cancelAt === null ? [] : [{ t: D.cancelAt, k: "alert" as const }]),
]
export const JUMPS = [...new Set(MARKS.map((m) => m.t))].sort((a, b) => a - b)

/* ---------- test des cinq questions ---------- */
const LEGACY_QUIZ = [
  { q: "Qui a lancé quel agent, et dans quel ordre ?", t: 420000, a: "Le principal seul : search, puis dev, puis review-spec et review-robustness ensemble, puis dev-fix." },
  { q: "À 5 min 00, qui attend qui ?", t: 300000, a: "Le principal attend review-spec et review-robustness ; search et dev ont remis." },
  { q: "Quel agent a échoué ou a été interrompu, et pourquoi ?", t: legacy.end, a: "dev-fix, coupé par Ctrl+C après 10 min 25 de travail (27 actions), alors que le principal l'attendait." },
  { q: "Qui a modifié quels fichiers ?", t: 420000, a: "dev déclare stats.py et test_stats.py ; les relecteurs se déclarent en lecture seule (l'un a comparé les sha256). Pour dev-fix, on ne sait pas : rien n'est mesuré." },
  { q: "Où en est le contexte du principal ?", t: 600000, a: "≈ " + tok(ctxAt(byId.main, 600000)) + " jetons (" + pct(ctxAt(byId.main, 600000)) + " de la fenêtre), soit " + (ctxAt(byId.main, 600000) / model.FLOOR_TOK).toFixed(1).replace(".", ",") + " étage sur la mairie. C'est une estimation tirée du journal ; le vrai chiffre demande l'étape 3 du plan." },
]

const TEAM_CONTEXT_T = team.end
const QUIZZES = {
  d98a684f: LEGACY_QUIZ,
  e9a22442: [
    { q: "Qui a lancé quel agent, et dans quel ordre ?", t: 305000, a: "Le principal a d’abord travaillé seul. Il a lancé reader et sender ensemble, puis a ouvert la branche verif depuis le repère « apres-equipe »." },
    { q: "À 3 min 10, qui attend qui ?", t: 190000, a: "Le principal attend reader, qui poursuit son travail. Sender a déjà remis." },
    { q: "Quel agent a échoué ou a été interrompu, et pourquoi ?", t: team.end, a: "Aucun. Reader, sender et verif ont tous remis leur travail." },
    { q: "Qui a modifié quels fichiers ?", t: team.end, a: "Le journal n’attribue aucun fichier. La mission confie l’écriture d’audit-result.json au seul reader." },
    { q: "Où en est le contexte du principal ?", t: TEAM_CONTEXT_T, a: `${ctxAt(byId.main, TEAM_CONTEXT_T).toLocaleString("fr-FR")} jetons, soit ${pct(ctxAt(byId.main, TEAM_CONTEXT_T))} de la fenêtre de ${WINDOW.toLocaleString("fr-FR")} jetons et ${floorsAt(byId.main, TEAM_CONTEXT_T).toFixed(1).replace(".", ",")} étages sur la mairie.` },
  ],
}
export const QUIZ = LEGACY ? QUIZZES.d98a684f : QUIZZES.e9a22442

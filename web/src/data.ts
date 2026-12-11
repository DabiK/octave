import raw from "./city-data.json"

/* ---------- types ---------- */
export type Cell = { a: string; id: string; s: number; e: number; status: string; label: string; code: string; len: number; vars: [string, "v" | "f"][]; out: number; err: boolean; last: number }
export type Call = { a: string; s: number; e: number; id: string; stop: string }
export type Role = "hall" | "search" | "dev" | "review" | "house"
export type Usage = {
  input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number
  cost?: { total: number; totalFromProvider: boolean }
}
type AgentRecord = {
  id: string; name: string; parent: string | null; objective: string; start: number; end: number | null
  status: string; result: string; files: string[]; model?: string; objLen?: number
  kind?: "spawn" | "fork"; base?: string; access?: Record<string, Right>; usage?: Usage
}
export type Agent = AgentRecord & {
  cells: Cell[]; calls: Call[]; kids: string[]; depth: number; role: Role
}
export type Kind = "future" | "exec" | "think" | "wait" | "done" | "bad"
export type AgentState = { k: Kind; label: string; since: number; awaited?: Agent[]; cell?: Cell }

type Raw = {
  session: string; date: string; model: string; end: number; cancelAt: number | null
  agents: (AgentRecord & { depth?: number; calls?: number })[]; cells: Cell[]; calls: Call[]
  convo: { t: number; who: string; text: string; len?: number }[]
  checkpoints?: { t: number; agent: string; name: string }[]
  shared?: { t: number; agent: string; spaces: string[]; versions: Record<string, number> }[]
}
const D = raw as unknown as Raw

export const SESSION = { id: D.session, date: D.date, model: D.model }
export const END = D.end
export const CANCEL = D.cancelAt ?? Infinity
export const USER_MSG = D.convo[0]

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

export const AGENTS: Agent[] = D.agents.map((a) => ({ ...a, cells: [], calls: [], kids: [], depth: 0, role: roleOf(a.id, a.name) }))
export const byId: Record<string, Agent> = Object.fromEntries(AGENTS.map((a) => [a.id, a]))
for (const a of AGENTS) {
  a.cells = D.cells.filter((c) => c.a === a.id)
  a.calls = D.calls.filter((c) => c.a === a.id)
  a.kids = AGENTS.filter((k) => k.parent === a.id).map((k) => k.id)
}
for (const a of AGENTS) a.depth = a.parent ? byId[a.parent].depth + 1 : 0
byId.main.objective = USER_MSG?.text ?? ""

/* Ordre de lecture : arbre en profondeur, enfants par heure de départ. */
export const ORDER: Agent[] = []
;(function walk(id: string) {
  ORDER.push(byId[id])
  byId[id].kids.map((k) => byId[k]).sort((x, y) => x.start - y.start).forEach((k) => walk(k.id))
})("main")

/* ---------- état à l'instant t ---------- */
export function stateAt(a: Agent, t: number): AgentState {
  if (a.start > t) return { k: "future", label: "", since: 0 }
  if (a.end != null && a.end <= t)
    return a.status === "done"
      ? { k: "done", label: "a remis son travail", since: a.end }
      : { k: "bad", label: "interrompu par Ctrl+C", since: a.end }
  const cell = a.cells.find((c) => c.s <= t && t < c.e)
  const live = a.kids.map((k) => byId[k]).filter((k) => k.start <= t && (k.end == null || k.end > t))
  if (cell && live.length) return { k: "wait", label: "attend " + live.map((k) => k.name).join(" et "), since: Math.max(cell.s, ...live.map((k) => k.start)), awaited: live, cell }
  if (cell) return { k: "exec", label: cell.label, since: cell.s, cell }
  const call = a.calls.find((c) => c.s <= t && t < c.e)
  if (call) return { k: "think", label: "réfléchit", since: call.s }
  const prev = [...a.cells, ...a.calls].filter((c) => c.e <= t).reduce((m, c) => Math.max(m, c.e), a.start)
  return { k: "think", label: "prépare la suite", since: prev }
}
export const KIND_NAME: Record<Kind, string> = { future: "", exec: "travaille", think: "réfléchit", wait: "attend", done: "a remis", bad: "interrompu" }
export const KIND_COLOR: Record<Kind, string> = { future: "var(--muted-foreground)", exec: "var(--work)", think: "var(--think)", wait: "var(--wait)", done: "var(--done)", bad: "var(--alert)" }

/* ---------- santé : contexte et jardin ----------
   Contexte : estimation, en caractères / 4. On compte la mission, le code envoyé et les sorties telles que le modèle
   les voit (aperçu plafonné à 4 096 caractères par cellule, d'après python-runtime.ts). Le journal ne garde ni le prompt
   système, ni les schémas d'outils, ni la réflexion du modèle. Aucune compaction n'est réglée pour cette session :
   la limite est la fenêtre du modèle (1 000 000 jetons d'après le catalogue de pi-ai). */
export const WINDOW = 1_000_000
export const DISPLAY = 4096
export const FLOOR_TOK = 3000
export const MAX_FLOORS = 6
export function ctxAt(a: Agent, t: number): number {
  if (a.start > t) return 0
  let chars = a.id === "main" ? (USER_MSG?.len ?? USER_MSG?.text.length ?? 0) : (a.objLen ?? a.objective.length)
  for (const c of a.cells) {
    if (c.s > t) continue
    chars += c.len + Math.min(DISPLAY, c.out) * Math.max(0, Math.min(1, (t - c.s) / Math.max(1, c.e - c.s)))
  }
  return chars / 4
}
export const floorsAt = (a: Agent, t: number) => Math.min(MAX_FLOORS, ctxAt(a, t) / FLOOR_TOK)
/* Jardin : noms définis au niveau du module par les cellules réussies, lus dans le code par le parseur Python. Déduit, pas observé.
   Le Python d'un agent lancé est fermé à sa remise (session.ts) : son jardin est alors récolté. Celui du principal reste. */
export const harvested = (a: Agent, t: number) => a.parent != null && a.end != null && a.end <= t
export type Name = { n: string; k: "v" | "f"; t: number }
export function gardenAt(a: Agent, t: number): Name[] {
  const out: Name[] = [], seen = new Set<string>()
  for (const c of [...a.cells].sort((p, q) => p.e - q.e)) {
    if (c.e > t || c.status !== "ok") continue
    for (const [n, k] of c.vars) if (!seen.has(n)) { seen.add(n); out.push({ n, k, t: c.e }) }
  }
  return out
}
export const errorsAt = (t: number) => AGENTS.flatMap((a) => a.cells.filter((c) => c.err && c.e <= t && c.e < CANCEL))
export const tok = (n: number) => (n < 1000 ? "< 1 k" : n < 10000 ? (n / 1000).toFixed(1).replace(".", ",") + " k" : Math.round(n / 1000) + " k")
export const pct = (n: number) => { const p = (n / WINDOW) * 100; return (p < 0.1 ? "< 0,1" : p.toFixed(p < 10 ? 1 : 0).replace(".", ",")) + " %" }
/* Pendant la session : seuls les agents encore en vie comptent. Une fois la session finie : le pic, annoncé comme tel. */
export function healthAt(t: number) {
  const over = t >= Math.min(CANCEL, END)
  const pool = AGENTS.filter((a) => a.start <= t && (over || !(a.end != null && a.end <= t) || a.id === "main"))
  const heavy = pool.reduce<Agent | null>((m, a) => (!m || ctxAt(a, t) > ctxAt(m, t) ? a : m), null)
  const names = pool.reduce((n, a) => n + gardenAt(a, t).length, 0)
  const errs = errorsAt(t)
  const ratio = heavy ? ctxAt(heavy, t) / WINDOW : 0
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
export const SAMPLE = {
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
  diff: [
    { a: "child:5", t: 885000, file: "mathkit/stats.py", plus: 21, minus: 7 },
    { a: "child:5", t: 905000, file: "tests/test_stats.py", plus: 14, minus: 0 },
  ],
}

export type Right = "read" | "append" | "write"
export const SPACE_LIMIT = 1_048_576
export type Fork = (typeof SAMPLE.forks)[number]
export type Space = (typeof SAMPLE.spaces)[number]
/* qui détient un droit : un agent réel (byId) ou une branche d'exemple */
export const holderStart = (id: string) => byId[id]?.start ?? SAMPLE.forks.find((f) => f.id === id)?.start ?? Infinity
export const holderEnd = (id: string) => (byId[id] ? byId[id].end : SAMPLE.forks.find((f) => f.id === id)?.end) ?? null
export const holderName = (id: string) => byId[id]?.name ?? SAMPLE.forks.find((f) => f.id === id)?.name ?? id
export const rightLive = (id: string, t: number) => holderStart(id) <= t && !((holderEnd(id) ?? Infinity) <= t)
export function spaceAt(sp: Space, t: number) {
  const done = sp.commits.filter((c) => c.t <= t)
  const bytes = done.length ? done[done.length - 1].bytes : 0
  return { version: done.length, bytes, ratio: bytes / SPACE_LIMIT, last: done[done.length - 1] }
}
export const HALL_START = Math.min(...SAMPLE.spaces.flatMap((sp) => Object.keys(sp.rights).map(holderStart)))
/* contexte d'une branche : celui de son parent au départ (au repère, ou à l'instant du fork), hérité et relu en cache, + le sien */
export const forkBase = (f: Fork) => (f.at === SAMPLE.checkpoint.name ? SAMPLE.checkpoint.t : f.start)
export const inheritedAt = (f: Fork) => ctxAt(byId[f.parent], forkBase(f))
export function forkCtx(f: Fork, t: number) {
  if (t < f.start) return { inherited: 0, own: 0 }
  const inherited = inheritedAt(f)
  const k = Math.min(1, (t - f.start) / (f.end - f.start))
  return { inherited, own: f.own * k }
}
export const RIGHT_NAME: Record<Right, string> = { read: "lecture", append: "ajout", write: "écriture" }

/* sélection : un agent réel, une branche d'exemple ou la halle */
export const HALL_ID = "hall"
export const forkById: Record<string, Fork> = Object.fromEntries(SAMPLE.forks.map((f) => [f.id, f]))
export const isSampleId = (id: string) => id === HALL_ID || id in forkById

/* Cache (exemple, modèle) : à chaque appel, tout ce qui avait déjà été envoyé est relu depuis le cache du fournisseur ;
   seul ce qui s'est ajouté depuis l'appel précédent est neuf. Le prompt système et les outils, absents de l'estimation,
   ne sont pas comptés. Le journal actuel ne mesure rien de ceci (usage absent d'events.jsonl). */
export type CacheState = { total: number; cached: number; share: number; calls: number }
const NO_CACHE: CacheState = { total: 0, cached: 0, share: 0, calls: 0 }
export function cacheAt(a: Agent, t: number): CacheState {
  const calls = a.calls.filter((c) => c.s <= t)
  if (!calls.length) return NO_CACHE
  const last = calls[calls.length - 1], prev = calls[calls.length - 2]
  const total = ctxAt(a, last.s)
  const cached = prev ? Math.min(total, ctxAt(a, prev.e)) : 0
  return { total, cached, share: total ? cached / total : 0, calls: calls.length }
}
/* une branche : son premier appel relit déjà la conversation copiée (même session fournisseur), puis un appel toutes les 30 s */
export const FORK_STEP = 30000
export function forkCacheAt(f: Fork, t: number): CacheState {
  if (t < f.start) return NO_CACHE
  const tt = Math.min(t, f.end), k = (x: number) => Math.max(0, Math.min(1, (x - f.start) / (f.end - f.start)))
  const n = Math.floor((tt - f.start) / FORK_STEP), at = f.start + n * FORK_STEP, inh = inheritedAt(f)
  const total = inh + f.own * k(at), cached = n ? inh + f.own * k(at - FORK_STEP) : inh
  return { total, cached, share: total ? cached / total : 0, calls: n + 1 }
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

export const FEED: FeedItem[] = (() => {
  const items: FeedItem[] = []
  if (USER_MSG) items.push({ kind: "user", id: "u0", t: USER_MSG.t, text: USER_MSG.text })
  for (const w of WAVES.filter((w) => w.parent === "main")) items.push({ kind: "delegate", id: w.id, t: w.start, agents: w.agents })
  for (const a of AGENTS) if (a.parent === "main" && a.status === "done" && a.end != null) items.push({ kind: "handin", id: "h-" + a.id, t: a.end, agent: a })
  for (const c of byId.main.cells) if (c.err && c.e < CANCEL) items.push({ kind: "error", id: "e-" + c.id, t: c.e, cell: c })
  if (D.cancelAt !== null) items.push({ kind: "cancel", id: "cancel", t: D.cancelAt, pending: AGENTS.filter((a) => a.parent && a.status === "cancelled") })
  for (const n of SAMPLE.notes) items.push({ kind: "sample", id: "n-" + n.t, t: n.t, from: byId.main, text: n.text })
  for (const m of SAMPLE.msgs.filter((m) => m.to === "main")) items.push({ kind: "sample", id: "s-" + m.t, t: m.t, from: byId[m.from], text: m.text })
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
export const MARKS = [
  ...AGENTS.filter((a) => a.parent).map((a) => ({ t: a.start, k: "start" as const })),
  ...AGENTS.filter((a) => a.parent && a.end != null && a.status === "done").map((a) => ({ t: a.end as number, k: "done" as const })),
  ...byId.main.cells.filter((c) => c.err && c.e < CANCEL).map((c) => ({ t: c.e, k: "alert" as const })),
  ...(D.cancelAt === null ? [] : [{ t: D.cancelAt, k: "alert" as const }]),
]
export const JUMPS = [...new Set(MARKS.map((m) => m.t))].sort((a, b) => a - b)

/* ---------- test des cinq questions ---------- */
export const QUIZ = [
  { q: "Qui a lancé quel agent, et dans quel ordre ?", t: 420000, a: "Le principal seul : search, puis dev, puis review-spec et review-robustness ensemble, puis dev-fix." },
  { q: "À 5 min 00, qui attend qui ?", t: 300000, a: "Le principal attend review-spec et review-robustness ; search et dev ont remis." },
  { q: "Quel agent a échoué ou a été interrompu, et pourquoi ?", t: END, a: "dev-fix, coupé par Ctrl+C après 10 min 25 de travail (27 actions), alors que le principal l'attendait." },
  { q: "Qui a modifié quels fichiers ?", t: 420000, a: "dev déclare stats.py et test_stats.py ; les relecteurs se déclarent en lecture seule (l'un a comparé les sha256). Pour dev-fix, on ne sait pas : rien n'est mesuré." },
  { q: "Où en est le contexte du principal ?", t: 600000, a: "≈ " + tok(ctxAt(byId.main, 600000)) + " jetons (" + pct(ctxAt(byId.main, 600000)) + " de la fenêtre), soit " + (ctxAt(byId.main, 600000) / FLOOR_TOK).toFixed(1).replace(".", ",") + " étage sur la mairie. C'est une estimation tirée du journal ; le vrai chiffre demande l'étape 3 du plan." },
]

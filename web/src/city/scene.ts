import { AGENTS, EXAMPLE, FORKS, SPACES, roadAgents, HALL_START, type Role, type Fork } from "../data"

/* Plan de la ville, en unités de sol. La ville est le graphe des lancements :
   - une route relie un agent à chaque sous-agent qu'il lance, et rien d'autre n'est une route ;
   - deux agents sans lien de lancement n'ont aucune route commune : les routes ne se croisent ni ne se touchent ;
   - une branche (fork) est reliée à son parent par un pont ;
   - la halle (espaces partagés) appartient à la session : elle est près de la mairie, sans route ; dépôts et droits volent en arc.
   Placement calculé, en une passe dans l'ordre de lancement : ce qui est placé ne bouge plus, comme en direct. */
export const F = 2.4
export type LotRole = Role | "warehouse"
export type Pt = [number, number]
export type Lot = { id: string; x: number; y: number; w: number; d: number; role: LotRole; start: number; front: Pt; top: number; side: -1 | 1; yard: Pt; bed?: Bed }
export type Bed = { x: number; y: number; w: number; d: number }
export type Plot = { id: string; x: number; y: number; w: number; d: number; start: number; label: string | null; sample?: boolean; side: -1 | 1 }
export type Road = { id: string; parent: string; pts: Pt[]; start: number }

const TOP: Record<LotRole, number> = { hall: 4.15, search: 2.7, dev: 2.5, review: 4.05, house: 2.3, warehouse: 0.5 }
export const RW = 0.8

type Rect = { x0: number; y0: number; x1: number; y1: number }
const rect = (x: number, y: number, w: number, d: number, m = 0): Rect => ({ x0: x - m, y0: y - m, x1: x + w + m, y1: y + d + m })
const grow = (r: Rect, m: number): Rect => ({ x0: r.x0 - m, y0: r.y0 - m, x1: r.x1 + m, y1: r.y1 + m })
const hits = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
const inside = (p: Pt, r: Rect) => p[0] > r.x0 && p[0] < r.x1 && p[1] > r.y0 && p[1] < r.y1
const segRect = (a: Pt, b: Pt, m: number): Rect => ({ x0: Math.min(a[0], b[0]) - m, y0: Math.min(a[1], b[1]) - m, x1: Math.max(a[0], b[0]) + m, y1: Math.max(a[1], b[1]) + m })
const len = (pts: Pt[]) => pts.slice(1).reduce((s, p, i) => s + Math.abs(p[0] - pts[i][0]) + Math.abs(p[1] - pts[i][1]), 0)

/* ---- la mairie et sa place ---- */
export const LOTS: Record<string, Lot> = {
  main: { id: "main", x: -5.8, y: -1.8, w: 3.6, d: 3.6, role: "hall", start: 0, front: [-1.4, 0.35], top: TOP.hall, side: 1, yard: [-1.5, 2.45], bed: { x: -3.7, y: 3.75, w: 2.6, d: 1.2 } },
}
export const PLAZA = rect(-5.8, -1.8, 3.6, 3.6, 1.9)
export const PLOTS: Plot[] = []
export const ROADS: Record<string, Road> = {}

/* ce que chaque élément occupe au sol : on n'y pose ni bâtiment, ni route */
type Foot = { id: string; lot: Rect; rest: Rect[] }
const FOOTS: Foot[] = [{ id: "main", lot: PLAZA, rest: [rect(-3.7, 3.75, 2.6, 1.2, 0.2), rect(-1.95, 2.0, 0.9, 0.9)] }]
const roadRects: { id: string; r: Rect }[] = []
const bridgeDots: Pt[] = []
/* une route ne passe jamais sous un pont, un pont ne passe jamais au-dessus d'une route */
const blocked = (r: Rect, skip?: string) =>
  FOOTS.some((f) => f.id !== skip && (hits(r, f.lot) || f.rest.some((q) => hits(r, q)))) || bridgeDots.some((p) => inside(p, grow(r, 0.35)))

/* un sous-agent : une route droite ou coudée part du pourtour de son parent ; le bâtiment est posé au bout, le jardin et
   l'habitant sur une face visible qui n'est pas celle d'arrivée. */
const DIRS: Pt[] = [[1, 0], [0, 1], [-1, 0], [0, -1]]
function sides(R: Rect) {
  return DIRS.map((d) => {
    const along: Pt = d[0] ? [0, 1] : [1, 0]
    const o: Pt = [d[0] > 0 ? R.x1 : R.x0, d[1] > 0 ? R.y1 : R.y0]
    const from: Pt = d[0] ? [o[0], R.y0] : [R.x0, o[1]]
    return { d, along, from, n: d[0] ? R.y1 - R.y0 : R.x1 - R.x0 }
  })
}
function lotAt(D: Pt, e: Pt, w: number) {
  const g = 0.3
  const x = e[0] > 0 ? D[0] + g : e[0] < 0 ? D[0] - g - w : D[0] - w / 2
  const y = e[1] > 0 ? D[1] + g : e[1] < 0 ? D[1] - g - w : D[1] - w / 2
  /* le jardin va au bout de la route (derrière le bâtiment) quand cette face est visible (+x, +y) ;
     sinon sur la face visible qui n'est pas celle d'arrivée. Jamais le long de la route : un frère pourra passer à côté. */
  const apronX = e[0] > 0 || e[1] < 0
  const bed: Bed = apronX ? { x: x + w + 0.4, y: y + w / 2 - 0.2, w: 1.1, d: 1.75 } : { x: x + w / 2, y: y + w + 0.4, w: 1.75, d: 1.1 }
  const yard: Pt = apronX ? [x + w + 0.95, y + w / 2 - 0.75] : [x + w / 2 - 0.8, y + w + 0.95]
  return { x, y, bed, yard }
}
/* Écarts minimaux. Une nouvelle maison garde assez de place autour d'elle pour qu'une route future puisse toujours passer
   entre elle et ses voisins (route + deux dégagements) : la première couronne ne peut pas enfermer son parent. */
const ROAD_LOT = 0.1 /* + marge propre de la maison (0,35) : 0,45 entre une route et un mur */
const ROAD_ROAD = 0.45 /* entre deux routes sans lien : elles ne se touchent pas */
const LOT_HARD = 1.35 /* autour d'une nouvelle maison, en plus de sa marge */
type LotSpot = ReturnType<typeof lotAt>
const footOf = (lot: LotSpot, w: number, extra = 0) => [rect(lot.x, lot.y, w, w, 0.35 + extra), rect(lot.bed.x, lot.bed.y, lot.bed.w, lot.bed.d, 0.15 + extra), rect(lot.yard[0] - 0.45, lot.yard[1] - 0.45, 0.9, 0.9, extra)]
const lotFree = (lot: LotSpot, w: number) => footOf(lot, w, LOT_HARD).every((r) => !blocked(r) && !roadRects.some((q) => hits(r, q.r)))
/* le gabarit garde une route loin des maisons qui ne sont pas les siennes (on ne la croirait pas desservie) ; la grille, en secours, peut frôler */
const ROAD_LOT_WIDE = 0.9
const segFree = (a: Pt, b: Pt, parent: string, lotGap = ROAD_LOT) => {
  const r = segRect(a, b, RW / 2 + lotGap), q = segRect(a, b, RW / 2 + ROAD_ROAD)
  /* la parcelle du parent est traversable (la route en part), mais pas son jardin ni son habitant */
  const own = segRect(a, b, RW / 2), mine = FOOTS.find((f) => f.id === parent)
  return !blocked(r, parent) && !roadRects.some((o) => hits(q, o.r)) && !mine?.rest.some((f) => hits(own, f))
}
function commit(id: string, parent: string, role: LotRole, start: number, depth: number, w: number, lot: LotSpot, D: Pt, pts: Pt[]) {
  LOTS[id] = { id, x: lot.x, y: lot.y, w, d: w, role, start, front: D, top: TOP[role] * (depth > 1 ? 0.85 : 1), side: 1, yard: lot.yard, bed: lot.bed }
  ROADS[id] = { id, parent, pts, start }
  const [a, ...rest] = footOf(lot, w)
  FOOTS.push({ id, lot: a, rest })
  pts.slice(1).forEach((p, i) => roadRects.push({ id, r: segRect(pts[i], p, RW / 2) }))
  const x0 = Math.min(lot.x, lot.bed.x, lot.yard[0] - 0.45) - 0.3, y0 = Math.min(lot.y, lot.bed.y, lot.yard[1] - 0.45) - 0.3
  const x1 = Math.max(lot.x + w, lot.bed.x + lot.bed.w, lot.yard[0] + 0.45) + 0.3, y1 = Math.max(lot.y + w, lot.bed.y + lot.bed.d, lot.yard[1] + 0.45) + 0.3
  PLOTS.push({ id: "plot-" + id, x: x0, y: y0, w: x1 - x0, d: y1 - y0, start, label: null, side: 1 })
}
/* sous-agents sans place : la ville est pleine autour de leur parent. Signalés sur le parent (« +N »), jamais cachés. */
export const OVERFLOW: Record<string, string[]> = {}

function placeChild(id: string, parent: string, role: LotRole, start: number, depth: number) {
  const P = LOTS[parent]
  if (!P) return
  const w = depth > 1 ? F * 0.8 : F
  const m = parent === "main" ? PLAZA.x1 - (P.x + P.w) : 0.45
  const R = rect(P.x, P.y, P.w, P.d, m), own = FOOTS.find((f) => f.id === parent)
  const wall = (S: Pt, d: Pt): Pt => [S[0] - d[0] * m, S[1] - d[1] * m]
  /* la route commence au pied du parent ; si l'habitant, le jardin du parent ou une autre route est sur le passage, au bord de sa parcelle */
  const withWall = (pts: Pt[]): Pt[] => {
    const d0: Pt = pts[1][0] !== pts[0][0] ? [Math.sign(pts[1][0] - pts[0][0]), 0] : [0, Math.sign(pts[1][1] - pts[0][1])]
    const W = wall(pts[0], d0), inner = segRect(W, pts[0], RW / 2 + 0.15)
    return own?.rest.some((q) => hits(inner, q)) || roadRects.some((q) => hits(inner, q.r)) ? pts : [W, ...pts]
  }
  /* 1. gabarit : un rayon droit (ou un coude) depuis un côté du parent, la maison au bout */
  let best: { score: number; pts: Pt[]; D: Pt; lot: LotSpot } | null = null
  for (const [facing, reach] of [[true, 10], [false, 10], [false, 20]] as const) {
    if (best) break
    for (const s of sides(R)) {
      const sidePen = s.d[0] < 0 || s.d[1] < 0 ? 1.2 : 0
      const u0 = facing ? m + 0.55 : 0.6, u1 = facing ? s.n - m - 0.55 : s.n - 0.6
      for (let u = u0; u <= u1 + 1e-6; u += 0.5) {
        const S: Pt = [s.from[0] + s.along[0] * u, s.from[1] + s.along[1] * u]
        for (let L1 = 2.8; L1 <= reach; L1 += 0.6) {
          const K: Pt = [S[0] + s.d[0] * L1, S[1] + s.d[1] * L1]
          const tries: { pts: Pt[]; e: Pt }[] = [{ pts: [S, K], e: s.d }]
          for (const e of [s.along, [-s.along[0], -s.along[1]] as Pt]) for (let L2 = 1.6; L2 <= reach * 0.7; L2 += 0.6) tries.push({ pts: [S, K, [K[0] + e[0] * L2, K[1] + e[1] * L2]], e })
          for (const c of tries) {
            const D = c.pts[c.pts.length - 1]
            /* une route droite vaut mieux qu'un coude : une maison au bout d'un rayon laisse passer les rayons voisins */
            const score = len(c.pts) + (c.pts.length > 2 ? 3.5 : 0) + sidePen + (c.e[0] < 0 || c.e[1] < 0 ? 1.0 : 0)
            if (best && score >= best.score) continue
            const lot = lotAt(D, c.e, w)
            if (!lotFree(lot, w)) continue
            if (!c.pts.slice(1).every((p, i) => segFree(c.pts[i], p, parent, ROAD_LOT_WIDE))) continue
            const own2 = footOf(lot, w).slice(1)
            if (c.pts.slice(1).some((p, i) => own2.some((f) => hits(segRect(c.pts[i], p, RW / 2), f)))) continue
            best = { score, pts: c.pts, D, lot }
          }
        }
      }
    }
  }
  if (best) return commit(id, parent, role, start, depth, w, best.lot, best.D, withWall(best.pts))
  /* 2. sinon : la place libre la plus proche, rejointe par une route tracée sur une grille (un virage coûte) depuis le bord du parent */
  const routed = routeOnGrid(parent, R, m, w)
  if (routed) return commit(id, parent, role, start, depth, w, routed.lot, routed.D, withWall(routed.pts))
  ;(OVERFLOW[parent] ??= []).push(id)
  if (typeof console !== "undefined") console.warn(`ville : plus de place pour ${id} autour de ${parent}`)
}

const CELL = 0.3, TURN = 1.5
const DIR4: Pt[] = [[1, 0], [0, 1], [-1, 0], [0, -1]]
function routeOnGrid(parent: string, R: Rect, m: number, w: number) {
  const pad = 22, gx0 = R.x0 - pad, gy0 = R.y0 - pad
  const nx = Math.ceil((R.x1 - R.x0 + 2 * pad) / CELL), ny = Math.ceil((R.y1 - R.y0 + 2 * pad) / CELL)
  const at = (ix: number, iy: number): Pt => [gx0 + ix * CELL, gy0 + iy * CELL]
  const free = new Uint8Array(nx * ny)
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
    const p = at(ix, iy)
    if (p[0] > R.x0 - 0.05 && p[0] < R.x1 + 0.05 && p[1] > R.y0 - 0.05 && p[1] < R.y1 + 0.05) continue
    if (segFree(p, p, parent)) free[iy * nx + ix] = 1
  }
  /* départs : les cases libres juste hors du bord du parent, en partant vers l'extérieur */
  const N = nx * ny * 4, cost = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1)
  const heap: number[] = []
  const push = (k: number) => { heap.push(k); let i = heap.length - 1; while (i > 0) { const j = (i - 1) >> 1; if (cost[heap[j]] <= cost[heap[i]]) break; [heap[i], heap[j]] = [heap[j], heap[i]]; i = j } }
  const pop = () => { const top = heap[0], last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let k = i; if (l < heap.length && cost[heap[l]] < cost[heap[k]]) k = l; if (r < heap.length && cost[heap[r]] < cost[heap[k]]) k = r; if (k === i) break; [heap[i], heap[k]] = [heap[k], heap[i]]; i = k } } return top }
  const origin = new Map<number, Pt>()
  for (const s of sides(R)) {
    const di = DIR4.findIndex((d) => d[0] === s.d[0] && d[1] === s.d[1])
    for (let u = 0.3; u <= s.n - 0.3 + 1e-6; u += CELL) {
      const S: Pt = [s.from[0] + s.along[0] * u, s.from[1] + s.along[1] * u]
      const ix = Math.round((S[0] + s.d[0] * CELL - gx0) / CELL), iy = Math.round((S[1] + s.d[1] * CELL - gy0) / CELL)
      if (ix < 0 || iy < 0 || ix >= nx || iy >= ny || !free[iy * nx + ix]) continue
      const k = (iy * nx + ix) * 4 + di, facing = u > m + 0.3 && u < s.n - m - 0.3
      const c0 = (facing ? 0 : 1) + (s.d[0] < 0 || s.d[1] < 0 ? 1.2 : 0)
      if (c0 < cost[k]) { cost[k] = c0; origin.set(k, s.d[0] ? [s.d[0] > 0 ? R.x1 : R.x0, gy0 + iy * CELL] : [gx0 + ix * CELL, s.d[1] > 0 ? R.y1 : R.y0]); push(k) }
    }
  }
  while (heap.length) {
    const k = pop(), c = cost[k], di = k & 3, cell = k >> 2, ix = cell % nx, iy = (cell / nx) | 0
    for (const t of [0, 1, 3]) {
      const nd = (di + t) & 3, jx = ix + DIR4[nd][0], jy = iy + DIR4[nd][1]
      if (jx < 0 || jy < 0 || jx >= nx || jy >= ny || !free[jy * nx + jx]) continue
      const nk = (jy * nx + jx) * 4 + nd, nc = c + CELL + (t ? TURN : 0)
      if (nc < cost[nk]) { cost[nk] = nc; prev[nk] = k; push(nk) }
    }
  }
  /* arrivée : la case la moins chère d'où une maison peut se poser devant, sans gêner personne */
  const ends: number[] = []
  for (let k = 0; k < N; k++) if (cost[k] < Infinity && cost[k] > 2.4) ends.push(k)
  ends.sort((a, b) => cost[a] + ((a & 3) >= 2 ? 1 : 0) - (cost[b] + ((b & 3) >= 2 ? 1 : 0)))
  for (const k of ends) {
    const cell = k >> 2, D = at(cell % nx, (cell / nx) | 0), e = DIR4[k & 3], lot = lotAt(D, e, w)
    if (!lotFree(lot, w)) continue
    const path: Pt[] = []
    for (let q = k; q >= 0; q = prev[q]) { const cq = q >> 2; path.push(at(cq % nx, (cq / nx) | 0)); if (prev[q] < 0) path.push(origin.get(q)!) }
    path.reverse()
    const pts = path.filter((p, i) => i === 0 || i === path.length - 1 || !((path[i - 1][0] === p[0] && p[0] === path[i + 1][0]) || (path[i - 1][1] === p[1] && p[1] === path[i + 1][1])))
    const own2 = footOf(lot, w).slice(1)
    if (pts.slice(1).some((p, i) => own2.some((f) => hits(segRect(pts[i], p, RW / 2), f)))) continue
    return { lot, D, pts }
  }
  return null
}

/* ---- annexes et halle ---- */
/* Branches : accolées à leur parent, reliées par un pont horizontal à l'écran. Dans le plan il part en diagonale,
   (-1, +1) vers la gauche de l'écran ou (+1, -1) vers la droite : parent et branche sont côte à côte sans se cacher. */
export type Annex = { id: string; parent: string; x: number; y: number; w: number; d: number; start: number; dir: -1 | 1; A: Pt; B: Pt; door: Pt; bed: Bed; yard: Pt; plot: Plot }
export const ANNEXES: Record<string, Annex> = {}
function candidate(P: Lot, dir: -1 | 1, t: number, L: number, s: number) {
  const b = 0.5
  if (dir < 0) {
    const A: Pt = t < P.d ? [P.x, P.y + t] : [P.x + t - P.d, P.y + P.d]
    const B: Pt = [A[0] - L, A[1] + L]
    const x = B[0] - s, y = B[1] - b
    return { A, B, x, y, bed: { x: x + 0.1, y: y + s + 0.15, w: 0.8, d: 0.85 }, yard: [x + 1.3, y + s + 0.6] as Pt, gap: P.x - (P.y + P.d) - (x + s - y) }
  }
  const A: Pt = t < P.w ? [P.x + P.w - t, P.y] : [P.x + P.w, P.y + t - P.w]
  const B: Pt = [A[0] + L, A[1] - L]
  const x = B[0] - b, y = B[1] - s
  return { A, B, x, y, bed: { x: x + b + 0.3, y: y + s + 0.15, w: 0.8, d: 0.85 }, yard: [x + b + 1.45, y + s + 0.6] as Pt, gap: x - (y + s) - (P.x + P.w - P.y) }
}
function placeFork(f: Fork) {
  const P = LOTS[f.parent]
  if (!P) return
  const s = Math.min(1.6, P.w * 0.6)
  const walls = [...Object.values(LOTS).filter((L) => L.id !== P.id).map((L) => rect(L.x, L.y, L.w, L.d, 0.1)), ...Object.values(ANNEXES).map((a) => rect(a.x, a.y, a.w, a.d, 0.15))]
  let best: (ReturnType<typeof candidate> & { dir: -1 | 1; score: number }) | null = null
  for (const dir of [-1, 1] as const) {
    const span = P.w + P.d, pref = dir < 0 ? P.d : P.w
    for (let t = 0.4; t <= span - 0.4 + 1e-6; t += 0.4) {
      for (let k = 0; k < 24; k++) {
        const L = 1.9 + k * 0.9
        const c = candidate(P, dir, t, L, s)
        if (c.gap < 0.8) continue
        const foot = [rect(c.x, c.y, s, s, 0.3), rect(c.bed.x, c.bed.y, c.bed.w, c.bed.d, 0.15), rect(c.yard[0] - 0.4, c.yard[1] - 0.4, 0.8, 0.8)]
        /* la place du parent peut accueillir ses branches ; ni route, ni autre bâtiment, ni jardin */
        if (foot.some((r) => FOOTS.some((o) => (o.id !== P.id && hits(r, o.lot)) || o.rest.some((q) => hits(r, q))) || roadRects.some((q) => hits(r, grow(q.r, 0.2))))) continue
        if (foot.some((r) => hits(r, rect(P.x, P.y, P.w, P.d, 0.3)))) continue
        let free = true
        for (let i = 1; i < 20 && free; i++) {
          const q: Pt = [c.A[0] + ((c.B[0] - c.A[0]) * i) / 20, c.A[1] + ((c.B[1] - c.A[1]) * i) / 20]
          if (walls.some((w) => inside(q, w)) || roadRects.some((r) => inside(q, grow(r.r, 0.15)))) free = false
        }
        if (!free) continue
        const score = L * 2 + Math.abs(t - pref) * 0.5 + (dir > 0 ? 0.3 : 0)
        if (!best || score < best.score) best = { ...c, dir, score }
        break
      }
    }
  }
  if (!best) return
  const c = best
  const minX = Math.min(c.x, c.bed.x, c.yard[0] - 0.4) - 0.3, minY = Math.min(c.y, c.bed.y, c.yard[1] - 0.4) - 0.3
  const maxX = Math.max(c.x + s, c.bed.x + c.bed.w, c.yard[0] + 0.4) + 0.3, maxY = Math.max(c.y + s, c.bed.y + c.bed.d, c.yard[1] + 0.4) + 0.3
  const plot: Plot = { id: "plot-" + f.id, x: minX, y: minY, w: maxX - minX, d: maxY - minY, start: f.start, label: null, sample: f.sample, side: 1 }
  FOOTS.push({ id: f.id, lot: rect(plot.x, plot.y, plot.w, plot.d, 0.05), rest: [] })
  for (let i = 0; i <= 10; i++) bridgeDots.push([c.A[0] + ((c.B[0] - c.A[0]) * i) / 10, c.A[1] + ((c.B[1] - c.A[1]) * i) / 10])
  const door: Pt = [c.B[0] - 0.3 * c.dir, c.B[1] + 0.3 * c.dir]
  ANNEXES[f.id] = { id: f.id, parent: P.id, x: c.x, y: c.y, w: s, d: s, start: f.start, dir: c.dir, A: c.A, B: c.B, door, bed: c.bed, yard: c.yard, plot }
}

/* La halle : à la session, pas à un agent. Sa place est réservée dès le départ, au coin avant de la place de la mairie
   (hors des sorties de routes), même si elle n'apparaît qu'au premier espace partagé. Pas de route. */
export const HALL = { x: 0.05, y: 2.15, w: 3.0, d: 3.1 }
function placeHall() {
  const { w, d } = HALL
  let best: { score: number; x: number; y: number } | null = null
  for (let x = PLAZA.x0 - w - 5; x <= PLAZA.x1 + 5; x += 0.25)
    for (let y = PLAZA.y0 - d - 5; y <= PLAZA.y1 + 5; y += 0.25) {
      const dx = Math.max(PLAZA.x0 - (x + w), 0, x - PLAZA.x1), dy = Math.max(PLAZA.y0 - (y + d), 0, y - PLAZA.y1)
      const score = Math.hypot(x - (PLAZA.x1 + 0.4), y - (PLAZA.y1 + 0.4)) + (dx && dy ? 0 : 2)
      if (best && score >= best.score) continue
      const r = rect(x, y, w, d, 0.4)
      if (blocked(r) || roadRects.some((q) => hits(r, grow(q.r, 0.2)))) continue
      best = { score, x, y }
    }
  if (best) Object.assign(HALL, { x: best.x, y: best.y })
  FOOTS.push({ id: "hall", lot: rect(HALL.x, HALL.y, w, d, 0.3), rest: [] })
}

/* ---- une seule passe, dans l'ordre de lancement ---- */
type Item = { start: number; order: number; run: () => void }
const items: Item[] = [
  ...roadAgents(AGENTS).map((a) => ({ start: a.start, order: 0, run: () => placeChild(a.id, a.parent as string, a.role, a.start, a.depth) })),
  ...FORKS.map((f) => ({ start: f.start, order: 1, run: () => placeFork(f) })),
  ...(SPACES.length ? [{ start: -1, order: 2, run: placeHall }] : []),
]
for (const it of items.sort((a, b) => a.start - b.start || a.order - b.order)) it.run()

export const STALLS = SPACES.map((sp, i) => {
  const x = HALL.x + 0.3, y = HALL.y + 0.3 + i * 1.45
  return { name: sp.name, x, y, w: 1.3, d: 0.65, crate: { x: x + 1.45, y: y + 0.1, w: 0.5, d: 0.5 } }
})
export const HALL_PLOT: Plot = { id: "hall-plot", x: HALL.x, y: HALL.y, w: HALL.w, d: HALL.d, start: 0, label: null, sample: EXAMPLE.spaces, side: 1 }

/* Dépôts et droits : de l'habitant (ou de la porte de la branche) jusqu'au devant de l'étal, en arc, hors des routes. */
export const doorOf = (id: string): Pt | null => (ANNEXES[id] ? ANNEXES[id].door : LOTS[id] ? LOTS[id].yard : null)
export const stallFront = (i: number): Pt => [STALLS[i].x + STALLS[i].w / 2, STALLS[i].y - 0.2]

/* ---- plateau, décor ---- */
const forkPlots = Object.values(ANNEXES).map((a) => a.plot)
export type Box = { x0: number; y0: number; x1: number; y1: number; start: number }
export const BOXES: Box[] = [
  { x0: PLAZA.x0, y0: PLAZA.y0, x1: PLAZA.x1, y1: Math.max(PLAZA.y1, 5.0), start: 0 },
  ...PLOTS.map((p) => ({ x0: p.x, y0: p.y, x1: p.x + p.w, y1: p.y + p.d, start: p.start })),
  ...Object.values(ROADS).flatMap((r) => r.pts.map((p) => ({ x0: p[0], y0: p[1], x1: p[0], y1: p[1], start: r.start }))),
  ...forkPlots.map((p) => ({ x0: p.x, y0: p.y, x1: p.x + p.w, y1: p.y + p.d, start: p.start })),
  ...(SPACES.length ? [{ x0: HALL.x, y0: HALL.y, x1: HALL.x + HALL.w, y1: HALL.y + HALL.d, start: HALL_START }] : []),
]
export const BOARD_M = 1.3
export const BOARD = {
  x0: Math.min(...BOXES.map((b) => b.x0)) - BOARD_M, x1: Math.max(...BOXES.map((b) => b.x1)) + BOARD_M,
  y0: Math.min(...BOXES.map((b) => b.y0)) - BOARD_M, y1: Math.max(...BOXES.map((b) => b.y1)) + BOARD_M, th: 0.55,
}
let seed = 11
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
export type Tree = { x: number; y: number; s: number; kind: 0 | 1 }
export const TREES: Tree[] = []
const freeAt = (x: number, y: number, m: number) => {
  const r = rect(x, y, 0, 0, m)
  return !FOOTS.some((f) => hits(r, f.lot) || f.rest.some((q) => hits(r, q))) && !roadRects.some((q) => hits(r, q.r)) && !forkPlots.some((p) => hits(r, rect(p.x, p.y, p.w, p.d))) && !bridgeDots.some((p) => inside(p, grow(r, 0.4)))
}
for (let x = BOARD.x0 + 0.6; x < BOARD.x1 - 0.4; x += 1.3 + rnd() * 0.9)
  for (let y = BOARD.y0 + 0.6; y < BOARD.y1 - 0.4; y += 1.3 + rnd() * 0.9) {
    const edge = x < BOARD.x0 + 1.4 || y < BOARD.y0 + 1.4 || x > BOARD.x1 - 1.4 || y > BOARD.y1 - 1.4
    if (rnd() < (edge ? 0.55 : 0.16) && freeAt(x, y, 0.75)) TREES.push({ x, y, s: 0.6 + rnd() * 0.4, kind: rnd() < 0.5 ? 0 : 1 })
  }
/* lampadaires le long des routes, en alternance de part et d'autre */
export const LAMPS: { x: number; y: number; start: number }[] = []
for (const r of Object.values(ROADS)) {
  let k = 0
  r.pts.slice(1).forEach((b, i) => {
    const a = r.pts[i], L = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1])
    const ux = Math.sign(b[0] - a[0]), uy = Math.sign(b[1] - a[1])
    for (let s = Math.min(1.6, L / 2); s < L - 0.3; s += 2.8) {
      const side = k++ % 2 ? 1 : -1, off = RW / 2 + 0.25
      LAMPS.push({ x: a[0] + ux * s - uy * off * side, y: a[1] + uy * s + ux * off * side, start: r.start })
    }
  })
}

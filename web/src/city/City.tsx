import { Children, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Check, Hourglass, LocateFixed, Minus, OctagonX, Plus } from "lucide-react"
import { FLOOR_TOK, HALL_ID, cacheAt, forkCacheAt, MAX_FLOORS, inheritedAt, AGENTS, HALL_START, RIGHT_NAME, CHECKPOINTS, DIFFS, EXAMPLE, FORKS, MESSAGES, SPACES, byId, contextAt, dur, fmt, floorsAt, forkCtx, forkNames, forkState, gardenAt, harvested, holderName, rightLive, short, spaceAt, stateAt, tok, type Agent, type AgentState, type Fork, type Right } from "../data"
import { REDUCED, rt, useT } from "../store"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { RoleIcon } from "../ui-bits"
import { ANNEXES, BOARD, BOARD_M, BOXES, HALL, HALL_PLOT, LAMPS, LOTS, OVERFLOW, PLAZA, PLOTS, ROADS, RW, STALLS, TREES, doorOf, stallFront, type Lot, type Plot } from "./scene"
import { BASE_H, BED_COLS, BED_ROWS, BRIDGE_MID, Bot, C, Crate, Envelope, FH, P, Tree, annex, annexTop, bridge, building, garden, mark, poly, roofPoint, stall, type G, type Sprout } from "./draw"

type Insets = { top: number; right: number; bottom: number; left: number }
const clamp01 = (v: number) => Math.max(0, Math.min(1, v))

/* point à une fraction d'une ligne brisée (en unités de sol) */
function along(pts: [number, number][], f: number): [number, number] {
  const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]))
  let d = seg.reduce((a, b) => a + b, 0) * clamp01(f)
  for (let i = 0; i < seg.length; i++) {
    if (d <= seg[i] || i === seg.length - 1) { const k = seg[i] ? d / seg[i] : 0; return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k] }
    d -= seg[i]
  }
  return pts[pts.length - 1]
}
/* trajet du parent jusqu'au seuil d'un bâtiment : la route de lancement */
function route(a: Agent): [number, number][] {
  return ROADS[a.id]?.pts ?? []
}

/* bornes de la scène à l'échelle 1 : le plateau grandit avec la ville, le cadrage suit */
function bounds(b: { x0: number; y0: number; x1: number; y1: number }) {
  const XS = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]].map(([x, y]) => [(x - y) * C, (x + y) * 0.5])
  return { x0: Math.min(...XS.map((p) => p[0])), x1: Math.max(...XS.map((p) => p[0])), y0: Math.min(...XS.map((p) => p[1])) - 3.4, y1: Math.max(...XS.map((p) => p[1])) + BOARD.th }
}

export function City({ sel, onSelect, sample, insets, compact, playing }: { sel: string | null; onSelect: (id: string | null) => void; sample: boolean; insets: Insets; compact: boolean; playing: boolean }) {
  const t = useT()
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ W: 800, H: 600 })
  const [view, setView] = useState({ z: 1, px: 0, py: 0 })
  const drag = useRef<{ x: number; y: number; px: number; py: number; moved: boolean } | null>(null)
  const moved = useRef(false)

  useEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setSize({ W: el.clientWidth, H: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const st = useMemo(() => Object.fromEntries(AGENTS.map((a) => [a.id, stateAt(a, t)])) as Record<string, AgentState>, [t])
  const visible = AGENTS.filter((a) => a.start <= t && LOTS[a.id])
  const fl = useMemo(() => Object.fromEntries(AGENTS.map((a) => [a.id, floorsAt(a, t)])) as Record<string, number>, [t])
  const grow = (start: number) => (REDUCED ? 1 : clamp01((t - start) / rt(0.7)))
  /* le plateau s'étend quand un nouvel élément apparaît (la couche d'exemple comprise seulement si elle est visible) */
  const bd = { ...BOXES[0] }
  for (const b of BOXES.slice(1)) {
    if (b.start > t) continue
    const k = grow(b.start)
    bd.x0 += (Math.min(bd.x0, b.x0) - bd.x0) * k; bd.y0 += (Math.min(bd.y0, b.y0) - bd.y0) * k
    bd.x1 += (Math.max(bd.x1, b.x1) - bd.x1) * k; bd.y1 += (Math.max(bd.y1, b.y1) - bd.y1) * k
  }
  const r20 = (n: number) => Math.round(n * 20) / 20
  const bk = { x0: r20(bd.x0 - BOARD_M), y0: r20(bd.y0 - BOARD_M), x1: r20(bd.x1 + BOARD_M), y1: r20(bd.y1 + BOARD_M) }
  const g: G = useMemo(() => {
    const { W, H } = size
    const fw = Math.max(120, W - insets.left - insets.right), fh = Math.max(120, H - insets.top - insets.bottom)
    const SB = bounds(bk)
    const u = Math.max(6, Math.min(fw / (SB.x1 - SB.x0), fh / (SB.y1 - SB.y0))) * view.z
    return { u, ox: insets.left + fw / 2 - (u * (SB.x0 + SB.x1)) / 2 + view.px, oy: insets.top + fh / 2 - (u * (SB.y0 + SB.y1)) / 2 + view.py }
  }, [size, insets.left, insets.right, insets.top, insets.bottom, view, bk.x0, bk.y0, bk.x1, bk.y1])


  /* ---- sol : plateau, place, routes, parcelles ---- */
  const ground: ReactNode[] = []
  const { x0, y0, x1, y1 } = bk, th = BOARD.th
  ground.push(poly(g, [[x0 + 0.4, y1, -th - 0.25], [x1 + 0.4, y1, -th - 0.25], [x1 + 0.4, y0 + 0.4, -th - 0.25]], "var(--shadow)", "none", { opacity: 0.5 }))
  ground.push(poly(g, [[x0, y1, 0], [x1, y1, 0], [x1, y1, -th], [x0, y1, -th]], "var(--ground-l)", "none"))
  ground.push(poly(g, [[x1, y0, 0], [x1, y1, 0], [x1, y1, -th], [x1, y0, -th]], "var(--ground-r)", "none"))
  ground.push(poly(g, [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]], "var(--ground)", "none"))
  /* la place de la mairie */
  ground.push(poly(g, [[PLAZA.x0, PLAZA.y0, 0], [PLAZA.x1, PLAZA.y0, 0], [PLAZA.x1, PLAZA.y1, 0], [PLAZA.x0, PLAZA.y1, 0]], "var(--plot)", "var(--plot-edge)"))
  const plotNode = (p: Plot) => {
    const k = grow(p.start)
    return poly(g, [[p.x, p.y, 0], [p.x + p.w, p.y, 0], [p.x + p.w, p.y + p.d, 0], [p.x, p.y + p.d, 0]], p.sample ? "var(--sample-soft)" : "var(--plot)", p.sample ? "var(--sample)" : "var(--plot-edge)", { opacity: k, ...(p.sample ? { strokeDasharray: "5 4" } : {}) })
  }
  PLOTS.filter((p) => p.start <= t).forEach((p) => ground.push(plotNode(p)))
  const checkpoints = CHECKPOINTS.filter((c) => (sample || !c.sample) && c.t <= t && LOTS[c.agent])
  const forks = FORKS.filter((f) => (sample || !f.sample) && f.start <= t && ANNEXES[f.id])
  const hallVisible = (sample || !EXAMPLE.spaces) && HALL_START <= t
  const hallTone = EXAMPLE.spaces ? "var(--sample)" : "var(--done)"
  for (const f of forks) ground.push(plotNode(ANNEXES[f.id].plot))
  if (hallVisible) ground.push(plotNode(HALL_PLOT))
  /* routes de lancement : une par lien parent → sous-agent ; elle pousse depuis le parent quand l'agent est lancé */
  for (const a of visible) {
    const r = ROADS[a.id]
    if (!r) continue
    const k = REDUCED ? 1 : clamp01((t - a.start) / rt(0.5)), total = r.pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - r.pts[i][0], p[1] - r.pts[i][1]), 0)
    let left = total * k
    const h = RW / 2
    r.pts.slice(1).forEach((b, i) => {
      const a0 = r.pts[i], L = Math.hypot(b[0] - a0[0], b[1] - a0[1])
      if (left <= 0) return
      const u = Math.min(1, left / L), e: [number, number] = [a0[0] + (b[0] - a0[0]) * u, a0[1] + (b[1] - a0[1]) * u]
      left -= L
      const ex = Math.min(a0[0], e[0]) - h, ey = Math.min(a0[1], e[1]) - h, fx = Math.max(a0[0], e[0]) + h, fy = Math.max(a0[1], e[1]) + h
      ground.push(poly(g, [[ex, ey, 0], [fx, ey, 0], [fx, fy, 0], [ex, fy, 0]], "var(--road)", "var(--road-edge)"))
    })
    /* marquage au centre : c'est une route, pas une allée */
    if (k >= 1) r.pts.slice(1).forEach((b, i) => {
      const a0 = r.pts[i], L = Math.hypot(b[0] - a0[0], b[1] - a0[1]), ux = (b[0] - a0[0]) / L, uy = (b[1] - a0[1]) / L
      for (let s = 0.5; s < L - 0.6; s += 1.2) {
        const p0 = [a0[0] + ux * s, a0[1] + uy * s], p1 = [a0[0] + ux * (s + 0.55), a0[1] + uy * (s + 0.55)], nx = -uy * 0.05, ny = ux * 0.05
        ground.push(poly(g, [[p0[0] + nx, p0[1] + ny, 0], [p1[0] + nx, p1[1] + ny, 0], [p1[0] - nx, p1[1] - ny, 0], [p0[0] - nx, p0[1] - ny, 0]], "var(--road-line)", "none"))
      }
    })
    /* les jointures des coudes, sans bordure */
    for (const q of r.pts.slice(1, -1)) if (k >= 1) ground.push(poly(g, [[q[0] - h + 0.04, q[1] - h + 0.04, 0], [q[0] + h - 0.04, q[1] - h + 0.04, 0], [q[0] + h - 0.04, q[1] + h - 0.04, 0], [q[0] - h + 0.04, q[1] + h - 0.04, 0]], "var(--road)", "none"))
  }

  /* ---- liens d'attente : du seuil de celui qui attend à celui qu'il attend ---- */
  const links: ReactNode[] = []
  for (const a of visible) {
    const s = st[a.id]
    if (s.k !== "wait" || !s.awaited) continue
    for (const k of s.awaited) {
      const r = route(k)
      if (!r.length) continue
      const d = r.map(([x, y], i) => (i ? "L" : "M") + P(g, x, y).map((n) => n.toFixed(1)).join(",")).join(" ")
      links.push(<path key={a.id + k.id} d={d} fill="none" stroke="var(--wait)" strokeWidth={2.4} strokeDasharray="2 7" strokeLinecap="round" className="march" />)
    }
  }

  /* ---- halos : sélection, fin de mission ---- */
  const rings: ReactNode[] = []
  const ringAt = (L: { x: number; y: number; w: number; d: number }, key: string, r: number, color: string, op: number, dash?: string) => {
    const [cx, cy] = P(g, L.x + L.w / 2, L.y + L.d / 2)
    rings.push(<ellipse key={key} cx={cx} cy={cy} rx={r * g.u * C * 1.42} ry={r * g.u * 0.71} fill="none" stroke={color} strokeWidth={2} opacity={op} strokeDasharray={dash} />)
  }
  if (sel && LOTS[sel] && byId[sel].start <= t) ringAt(LOTS[sel], "sel", (LOTS[sel].w / 2) * 1.5, "var(--foreground)", 0.55, "6 5")
  const selectedFork = forks.find((f) => f.id === sel)
  if (selectedFork) {
    const L = ANNEXES[selectedFork.id]
    ringAt(L, "sel", (L.w / 2) * 1.6, selectedFork.sample ? "var(--sample)" : "var(--foreground)", 0.7, "6 5")
  }
  if (hallVisible && sel === HALL_ID) ringAt(HALL, "sel", (HALL.w / 2) * 1.25, hallTone, 0.7, "6 5")
  for (const a of visible) {
    if (a.end == null || a.end > t) continue
    const f = (t - a.end) / rt(1.4)
    if (f >= 0 && f < 1 && !REDUCED) ringAt(LOTS[a.id], "p" + a.id, (LOTS[a.id].w / 2) * (1.2 + f), a.status === "done" ? "var(--done)" : "var(--alert)", 1 - f)
  }

  /* ---- objets, triés par profondeur ---- */
  type Obj = { z: number; node: ReactNode }
  const objs: Obj[] = []
  for (const tr of TREES.filter((tr) => tr.x > x0 + 0.3 && tr.x < x1 - 0.3 && tr.y > y0 + 0.3 && tr.y < y1 - 0.3)) { const [sx, sy] = P(g, tr.x, tr.y); objs.push({ z: tr.x + tr.y, node: <Tree key={"t" + tr.x + tr.y} x={sx} y={sy} s={tr.s * g.u} kind={tr.kind} /> }) }
  for (const l of LAMPS) {
    if (l.start > t) continue
    const [sx, sy] = P(g, l.x, l.y), h = g.u * 1.35 * grow(l.start)
    objs.push({ z: l.x + l.y, node: <g key={"l" + l.x + "," + l.y}><line x1={sx} x2={sx} y1={sy} y2={sy - h} stroke="var(--roof-r)" strokeWidth={Math.max(1.2, g.u * 0.07)} /><circle cx={sx} cy={sy - h} r={g.u * 0.13} fill="var(--win-on)" opacity={0.9} /></g> })
  }
  const lotNode = (L: Lot, a: Agent, s: AgentState) => {
    const k = grow(a.start), floors = fl[a.id] * k
    const lit = s.k === "exec"
    const cache = cacheAt(a, t, sample)
    const nodes = Children.toArray(building(g, L, { lit, grow: k, dim: s.k === "done", floors, cache: cache?.share, sampleCache: cache?.sample }))
    const extra: ReactNode[] = []
    if (lit) { const [gx, gy] = P(g, L.x + L.w / 2, L.y + L.d + 0.6); extra.push(<ellipse key="glow" cx={gx} cy={gy} rx={g.u * 1.5} ry={g.u * 0.6} fill="var(--glow)" />) }
    if (L.role === "dev" && lit && !REDUCED) {
      const [sx, sy] = P(g, L.x + L.w - 0.43, L.y + 0.47, 1.35 + floors * FH + 1.15)
      for (const i of [0, 1, 2]) extra.push(<circle key={"sm" + i} className="smoke" style={{ animationDelay: i * 0.8 + "s" }} cx={sx} cy={sy - 4} r={g.u * 0.16} fill="var(--wall-l)" stroke="var(--wall-line)" strokeWidth={0.6} />)
    }
    if (s.k === "done" && a.end != null) {
      const [fx, fy] = roofPoint(g, L, 1, floors)
      const f = REDUCED ? 1 : clamp01((t - a.end) / rt(0.8)), h = g.u * 0.95
      extra.push(<g key="flag"><line x1={fx} x2={fx} y1={fy} y2={fy - h} stroke="var(--roof-r)" strokeWidth={1.4} /><path d={`M${fx},${fy - h * (0.35 + 0.65 * f)} l${g.u * 0.55},${g.u * 0.17} l${-g.u * 0.55},${g.u * 0.17}z`} fill="var(--done)" /></g>)
    }
    if (s.k === "bad") {
      const [fx, fy] = roofPoint(g, L, 1, floors)
      extra.push(<g key="bad"><circle cx={fx} cy={fy - g.u * 0.45} r={g.u * 0.32} fill="var(--alert)" stroke="var(--card)" strokeWidth={2} /><path d={`M${fx - g.u * 0.12},${fy - g.u * 0.57} l${g.u * 0.24},${g.u * 0.24} m0,${-g.u * 0.24} l${-g.u * 0.24},${g.u * 0.24}`} stroke="var(--card)" strokeWidth={2} strokeLinecap="round" /></g>)
    }
    return (
      <g key={L.id} data-a={L.id} className="lot" style={{ cursor: "pointer", opacity: s.k === "done" ? 0.92 : 1 }} onClick={() => { if (!moved.current) onSelect(L.id) }}>
        {extra.filter((e) => (e as { key?: string }).key === "glow")}
        {nodes}
        {extra.filter((e) => (e as { key?: string }).key !== "glow")}
      </g>
    )
  }
  for (const a of visible) objs.push({ z: LOTS[a.id].x + LOTS[a.id].w / 2 + LOTS[a.id].y + LOTS[a.id].d / 2, node: lotNode(LOTS[a.id], a, st[a.id]) })
  /* jardins : une plante par nom défini ; au-delà du carré plein, les plantes fleurissent */
  const sprout = (born: number) => (REDUCED ? 1 : clamp01((t - born) / rt(0.6)))
  /* hauteurs d'une branche : rez-de-chaussée du parent, étages hérités (contexte du parent au départ), dessus du pont */
  const forkZ = (f: Fork) => {
    const base = BASE_H[LOTS[f.parent].role], inh = Math.min(MAX_FLOORS, inheritedAt(f) / FLOOR_TOK)
    return { base, inh: f.sample ? inh : Math.min(inh, fl[f.id]), top: base + inh * FH }
  }
  for (const a of visible) {
    const b = LOTS[a.id].bed
    if (!b || grow(a.start) < 1) continue
    const names = gardenAt(a, t), cap = BED_COLS * BED_ROWS
    /* à la remise, le Python de l'agent ferme : les plantes rentrent sous terre, le carré reste */
    const keep = harvested(a, t) ? (REDUCED ? 0 : 1 - clamp01((t - (a.end as number)) / rt(0.8))) : 1
    const plants: Sprout[] = keep <= 0 ? [] : names.slice(0, cap).map((n) => ({ k: n.k, grow: sprout(n.t) * keep, bloom: 0 }))
    if (keep > 0) names.slice(cap).forEach((n, j) => { const p = plants[j % cap]; p.bloom = Math.max(p.bloom, sprout(n.t)) * keep })
    objs.push({ z: b.x + b.w / 2 + b.y + b.d / 2, node: <g key={"gd" + a.id} className="lot" style={{ cursor: "pointer" }} onClick={() => { if (!moved.current) onSelect(a.id) }}>{Children.toArray(garden(g, b, plants))}</g> })
  }
  for (const ck of checkpoints) {
    const L = LOTS[ck.agent], z = BASE_H[L.role] + floorsAt(byId[ck.agent], ck.t) * FH
    objs.push({ z: L.x + L.w / 2 + L.y + L.d / 2 + 0.01, node: <g key={`mark-${ck.agent}-${ck.t}-${ck.name}`} opacity={grow(ck.t)}>{Children.toArray(mark(g, L, z, ck.sample))}</g> })
  }
  for (const f of forks) {
    const L = ANNEXES[f.id], k = grow(f.start), own = forkCtx(f, t), kind = forkState(f, t).k, fz = forkZ(f), cache = forkCacheAt(f, t, sample)
    const extra: ReactNode[] = []
    /* le pont : il sort du parent, puis l'annexe pousse au bout */
    const kb = REDUCED ? 1 : clamp01((t - f.start) / rt(0.7))
    objs.push({ z: L.A[0] + L.A[1] + 0.5, node: <g key={"br" + f.id} opacity={kind === "done" ? 0.8 : 1} className="lot" style={{ cursor: "pointer" }} onClick={() => { if (!moved.current) onSelect(f.id) }}>{Children.toArray(bridge(g, L.A, L.B, fz.top, kb, f.sample))}</g> })
    if (kind === "done") {
      const [fx, fy] = P(g, L.x + L.w / 2, L.y + L.d / 2, annexTop(fz.inh, own, k, fz.base))
      const fl = REDUCED ? 1 : clamp01((t - f.end) / rt(0.8)), h = g.u * 0.95
      extra.push(<g key="flag"><line x1={fx} x2={fx} y1={fy} y2={fy - h} stroke="var(--roof-r)" strokeWidth={1.4} /><path d={`M${fx},${fy - h * (0.35 + 0.65 * fl)} l${g.u * 0.55},${g.u * 0.17} l${-g.u * 0.55},${g.u * 0.17}z`} fill="var(--done)" /></g>)
    }
    objs.push({ z: L.x + L.w / 2 + L.y + L.d / 2, node: <g key={f.id} opacity={kind === "done" ? 0.92 : 1} className="lot" style={{ cursor: "pointer" }} onClick={() => { if (!moved.current) onSelect(f.id) }}>{Children.toArray(annex(g, L, k, fz.inh, own, kind === "exec", fz.base, f.sample, cache?.share, cache?.sample))}{extra}</g> })
    const all = forkNames(f, t)
    const keep = t >= f.end ? (REDUCED ? 0 : 1 - clamp01((t - f.end) / rt(0.8))) : 1
    const plants: Sprout[] = keep <= 0 ? [] : all.slice(0, 6).map((n) => ({ k: n.k, grow: sprout(n.t) * keep, bloom: 0 }))
    if (keep > 0) all.slice(6).forEach((n, j) => { const p = plants[j % 6]; p.bloom = Math.max(p.bloom, sprout(n.t)) * keep })
    const b = L.bed!
    objs.push({ z: b.x + b.w / 2 + b.y + b.d / 2, node: <g key={"gd" + f.id} className="lot" style={{ cursor: "pointer" }} onClick={() => { if (!moved.current) onSelect(f.id) }}>{Children.toArray(garden(g, b, plants, f.sample, 2, 3))}</g> })
    const pose = kind === "done" ? (t - f.end < rt(2.5) && !REDUCED ? "wave" : null) : "stand"
    if (pose && k >= 1) { const [bx, by] = P(g, L.yard[0], L.yard[1]); objs.push({ z: L.yard[0] + L.yard[1] + 0.3, node: <g key={"b" + f.id} opacity={0.85} className="lot" style={{ cursor: "pointer" }} onClick={() => { if (!moved.current) onSelect(f.id) }}><Bot x={bx} y={by} s={Math.min(g.u * 2.2, Math.max(34, g.u * 1.3))} kind={kind} pose={pose} /></g> }) }
  }
  if (hallVisible)
    SPACES.forEach((sp, i) => {
      const S = STALLS[i], st = spaceAt(sp, t)
      objs.push({ z: S.x + S.w / 2 + S.y + S.d / 2 + 0.6, node: <g key={"st" + i} className="lot" style={{ cursor: "pointer" }} onClick={() => { if (!moved.current) onSelect(HALL_ID) }}>{Children.toArray(stall(g, S, st.ratio, st.ratio > 0.6 ? "var(--work)" : hallTone, grow(HALL_START), EXAMPLE.spaces))}</g> })
    })
  /* habitants */
  for (const a of visible) {
    const s = st[a.id], L = LOTS[a.id]
    let pose: "stand" | "sit" | "wave" | null = s.k === "wait" ? "sit" : s.k === "exec" || s.k === "think" ? "stand" : null
    if (s.k === "done" && a.end != null && t - a.end < rt(2.5) && !REDUCED) pose = "wave"
    if (!pose || grow(a.start) < 1) continue
    const [bx, by] = P(g, L.yard[0], L.yard[1])
    objs.push({ z: L.yard[0] + L.yard[1] + 0.3, node: <g key={"b" + a.id} className="lot" style={{ cursor: "pointer" }} onClick={() => { if (!moved.current) onSelect(a.id) }}><Bot x={bx} y={by} s={Math.min(g.u * 2.2, Math.max(34, g.u * 1.3))} kind={s.k} pose={pose} /></g> })
  }
  objs.sort((p, q) => p.z - q.z)

  /* ---- courrier : la mission part, la remise revient ---- */
  const mail: ReactNode[] = []
  if (!REDUCED)
    for (const a of visible) {
      const r = route(a)
      if (!r.length) continue
      const go = (t - a.start) / rt(1.6)
      if (go >= 0 && go < 1) { const [x, y] = along(r, go); const [sx, sy] = P(g, x, y, 0.55); mail.push(<Envelope key={"m" + a.id} x={sx} y={sy} s={g.u * 0.9} />) }
      if (a.end != null && a.status === "done") {
        const back = (t - a.end) / rt(1.6)
        if (back >= 0 && back < 1) { const [x, y] = along([...r].reverse(), back); const [sx, sy] = P(g, x, y, 0.55); mail.push(<Envelope key={"r" + a.id} x={sx} y={sy} s={g.u * 0.9} back />) }
      }
    }
  /* cagettes : chaque dépôt part de la porte de son auteur vers l'étal ; l'enveloppe d'une branche revient au repère */
  /* dépôts et droits ne passent pas par les routes (réservées aux lancements) : ils volent en arc jusqu'à l'étal */
  const arc = (id: string, i: number) => { const a = doorOf(id); return a ? { a, b: stallFront(i) } : null }
  const arcAt = (r: { a: [number, number]; b: [number, number] }, f: number, lift = 0.55): [number, number, number] => {
    const d = Math.hypot(r.b[0] - r.a[0], r.b[1] - r.a[1])
    return [r.a[0] + (r.b[0] - r.a[0]) * f, r.a[1] + (r.b[1] - r.a[1]) * f, lift + Math.sin(Math.PI * f) * Math.min(3.2, 0.9 + d * 0.22)]
  }
  if (!REDUCED) {
    if (hallVisible) SPACES.forEach((sp, i) => sp.commits.forEach((c) => {
      const f = (t - c.t) / rt(1.8), r = arc(c.a, i)
      if (f < 0 || f >= 1 || !r) return
      const [x, y, z] = arcAt(r, f); const [sx, sy] = P(g, x, y, z)
      mail.push(<Crate key={`c-${i}-${c.t}-${c.version ?? c.a}`} x={sx} y={sy} s={g.u * 0.9} sample={EXAMPLE.spaces} />)
    }))
    for (const f of forks) {
      const back = (t - f.end) / rt(1.6)
      if (back < 0 || back >= 1 || forkState(f, t).k !== "done") continue
      /* la remise revient par le pont, à sa hauteur */
      const an = ANNEXES[f.id], [x, y] = along([an.B, an.A], back); const [sx, sy] = P(g, x, y, forkZ(f).top - BRIDGE_MID)
      mail.push(<Envelope key={"rf" + f.id} x={sx} y={sy} s={g.u * 0.9} back />)
    }
  }
  /* droits de l'agent sélectionné : plein = écriture, tirets = ajout, pointillés = lecture */
  const rightPath = (id: string, i: number) => { const r = arc(id, i); return r ? Array.from({ length: 21 }, (_, j) => arcAt(r, j / 20, 0.1)) : null }
  const holders = !hallVisible || !sel ? [] : sel === HALL_ID ? [...new Set(SPACES.flatMap((sp) => Object.keys(sp.rights)))] : [sel]
  for (const id of holders) {
    if (!rightLive(id, t)) continue
    SPACES.forEach((sp, i) => {
      const r = (sp.rights as Record<string, Right>)[id], route = r && rightPath(id, i)
      if (!route) return
      const d = route.map(([x, y, z], j) => (j ? "L" : "M") + P(g, x, y, z).map((n) => n.toFixed(1)).join(",")).join(" ")
      links.push(<path key={"r" + id + i} d={d} fill="none" stroke={hallTone} strokeWidth={sel === HALL_ID ? 1.8 : 2.4} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={r === "write" ? undefined : r === "append" ? "9 5" : "1.5 6"} opacity={sel === HALL_ID ? 0.6 : 0.85} />)
    })
  }
  for (const m of MESSAGES) {
      if (!sample && m.sample) continue
      const f = (t - m.t) / rt(2.2)
      if (f < 0 || f >= 1 || !LOTS[m.from] || !LOTS[m.to]) continue
      const [ax, ay] = roofPoint(g, LOTS[m.from], 1, fl[m.from]), [bx, by] = roofPoint(g, LOTS[m.to], 1, fl[m.to])
      const cx = (ax + bx) / 2, cy = Math.min(ay, by) - Math.abs(bx - ax) * 0.25 - 30
      const q = (u: number) => [(1 - u) ** 2 * ax + 2 * (1 - u) * u * cx + u ** 2 * bx, (1 - u) ** 2 * ay + 2 * (1 - u) * u * cy + u ** 2 * by]
      const [ex, ey] = q(REDUCED ? 1 : f)
      mail.push(<g key={m.sample ? "s" + m.t : "m" + m.seq} opacity={f > 0.75 ? (1 - f) * 4 : 1}><path d={`M${ax},${ay} Q${cx},${cy} ${bx},${by}`} fill="none" stroke={m.sample ? "var(--sample)" : "var(--think)"} strokeWidth={1.6} strokeDasharray={m.sample ? "4 4" : undefined} /><Envelope x={ex} y={ey} s={g.u * 0.8} /></g>)
    }

  /* ---- étiquettes HTML, écartées si elles se chevauchent ---- */
  type Tag = { id: string; x: number; y: number; w: number; h: number; a: Agent | null; oy: number; fork?: Fork }
  const tags: Tag[] = []
  for (const a of visible) {
    const s = st[a.id], L = LOTS[a.id]
    const [x, y] = roofPoint(g, L, grow(a.start), fl[a.id] * grow(a.start))
    const annot = !compact && (s.k === "exec" || s.k === "think" || s.k === "wait")
    const ty = y - (s.k === "bad" ? g.u * 0.9 : s.k === "done" ? g.u * 1.05 : 8)
    const chip = sample && DIFFS.some((d) => d.a === a.id && d.t <= t) ? 26 : 0
    tags.push({ id: a.id, x, y: ty, oy: ty, w: Math.max(a.name.length * 8.4 + 48, chip ? 280 : 0), h: (annot ? 50 : 30) + chip, a })
  }
  for (const f of forks) {
    const L = ANNEXES[f.id], own = forkCtx(f, t), k = grow(f.start), fz = forkZ(f)
    const [x, y] = P(g, L.x + L.w / 2, L.y + L.d / 2, annexTop(fz.inh, own, k, fz.base))
    const ty = y - (forkState(f, t).k === "done" ? g.u * 1.05 : 8)
    tags.push({ id: f.id, x, y: ty, oy: ty, w: compact ? 30 : f.name.length * 8.4 + 40, h: compact ? 26 : 30, a: null, fork: f })
  }
  const hallAt = hallVisible ? P(g, HALL.x + HALL.w * 0.55, HALL.y + HALL.d) : null
  const placed: Tag[] = []
  /* les agents réels d'abord ; une branche cède la place en glissant vers son côté, puis vers le haut */
  const topLimit = (insets?.top ?? 0) + 2
  const clampX = (tg: Tag) => (tg.x = Math.max(tg.w / 2 + 6, Math.min(size.W - tg.w / 2 - 6, tg.x)))
  const hitOf = (tg: Tag) => placed.find((p) => Math.abs(p.x - tg.x) < (p.w + tg.w) / 2 + 4 && tg.y > p.y - p.h - 4 && tg.y - tg.h < p.y + 4)
  for (const tg of [...tags].sort((p, q) => (p.fork ? 1 : 0) - (q.fork ? 1 : 0) || q.y - p.y)) {
    clampX(tg)
    if (tg.fork) {
      /* une branche essaie : au-dessus de son annexe, glissée vers son côté, puis sous son annexe */
      const an = ANNEXES[tg.fork.id], side = an?.dir ?? -1, x0 = tg.x, y0 = tg.y
      const below = an ? P(g, an.x + an.w / 2, an.y + an.d, 0)[1] + tg.h + 14 : y0
      const ok = () => !hitOf(tg) && tg.y - tg.h > topLimit
      const tries: [number, number][] = [[x0, y0]]
      const h0 = hitOf(tg)
      /* d'abord un peu plus haut, comme les autres étiquettes, tant qu'on reste sous le bulletin */
      let up = y0
      for (let i = 0; i < 3; i++) { tg.y = up; const hit = hitOf(tg); if (!hit) break; up = hit.y - hit.h - 6 }
      tg.y = y0
      if (up !== y0) tries.push([x0, up])
      if (h0) tries.push([side < 0 ? h0.x - (h0.w + tg.w) / 2 - 6 : h0.x + (h0.w + tg.w) / 2 + 6, y0])
      tries.push([x0, below])
      tries.push([x0 + side * (tg.w + 8), below], [x0 + side * (tg.w + 8), y0])
      let done = false
      for (const [x, y] of tries) { tg.x = x; tg.y = y; clampX(tg); if (ok()) { done = true; break } }
      if (!done) { tg.x = x0; tg.y = y0; clampX(tg); for (let i = 0; i < 4; i++) { const hit = hitOf(tg); if (!hit) break; tg.y = hit.y - hit.h - 6 } }
      placed.push(tg)
      continue
    }
    for (let i = 0; i < 4; i++) {
      const hit = hitOf(tg)
      if (!hit) break
      tg.y = hit.y - hit.h - 6
    }
    placed.push(tg)
  }

  const district = PLOTS.filter((p) => p.label && p.start <= t).map((p) => {
    const [x, y] = P(g, p.x + p.w, p.y + p.d)
    return <div key={p.id} className="pointer-events-none absolute -translate-x-1/2 rounded-full whitespace-nowrap bg-[color-mix(in_srgb,var(--plot)_80%,transparent)] px-2 text-[13px] text-muted-foreground" style={{ left: x, top: y + 4, opacity: grow(p.start) }}>{p.label}</div>
  })

  /* ---- déplacement et zoom ---- */
  const zoomBy = (f: number) => setView((v) => ({ ...v, z: Math.max(0.6, Math.min(3, v.z * f)) }))
  const onDown = (e: React.PointerEvent) => { if ((e.target as Element).closest("button")) return; drag.current = { x: e.clientX, y: e.clientY, px: view.px, py: view.py, moved: false }; moved.current = false }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) > 5) { d.moved = true; moved.current = true; (e.currentTarget as Element).setPointerCapture(e.pointerId) }
    if (d.moved) setView((v) => ({ ...v, px: d.px + dx, py: d.py + dy }))
  }
  const onUp = () => { drag.current = null; setTimeout(() => { moved.current = false }, 0) }

  return (
    <div ref={box} className={"city absolute inset-0 overflow-hidden select-none " + (compact ? "touch-pan-y " : "touch-none ") + (playing ? "" : "paused")} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      onWheel={(e) => { if (e.ctrlKey) { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.08 : 0.92) } }}
      onClick={(e) => { if (!moved.current && !(e.target as Element).closest(".lot, button")) onSelect(null) }}>
      <svg width={size.W} height={size.H} className="absolute inset-0 block" role="img" aria-label="Ville des agents : chaque bâtiment est un agent, chaque route relie un agent à un sous-agent qu'il a lancé">
        <defs>
          <radialGradient id="sky" cx="50%" cy="40%" r="75%"><stop offset="0" stopColor="var(--stage)" /><stop offset="1" stopColor="var(--stage-2)" /></radialGradient>
          <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="var(--sample-wall)" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--sample)" strokeWidth="2.2" opacity="0.55" />
          </pattern>
          <pattern id="hatchO" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="var(--sample)" strokeWidth="2" opacity="0.5" /></pattern>
          <pattern id="hatchCache" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="var(--think)" strokeWidth="2" opacity="0.5" /></pattern>
        </defs>
        <rect width={size.W} height={size.H} fill="url(#sky)" />
        <g>{Children.toArray(ground)}</g>
        <g>{rings}</g>
        <g>{links}</g>
        <g>{objs.map((o) => o.node)}</g>
        <g className="pointer-events-none">{mail}</g>
      </svg>
      {district}
      {placed.filter((tg) => tg.oy - tg.y > 6).map((tg) => <div key={"lead" + tg.id} className="pointer-events-none absolute w-px bg-foreground/35" style={{ left: tg.x, top: tg.y, height: tg.oy - tg.y }} />)}
      {hallAt && <HallCard tag={{ x: Math.max(compact ? 70 : 100, hallAt[0]), y: hallAt[1] + 10 }} t={t} compact={compact} sel={sel === HALL_ID} onSelect={onSelect} />}
      {!compact && checkpoints.map((ck) => {
        const L = LOTS[ck.agent], [x, y] = P(g, L.x + L.w * 0.4, L.y + L.d)
        return <div key={`label-${ck.agent}-${ck.t}-${ck.name}`} className={"pointer-events-none absolute -translate-x-1/2 rounded-full whitespace-nowrap bg-card/85 px-2 text-[13px] " + (ck.sample ? "text-[var(--sample)]" : "text-[var(--think)]")} style={{ left: x, top: y + 4 }}>repère « {ck.name} »</div>
      })}
      {placed.map((tg) => tg.fork ? <ForkTag key={tg.id} tag={tg} f={tg.fork} t={t} compact={compact} sel={sel === tg.id} onSelect={onSelect} /> : <NameTag key={tg.id} tag={tg} s={tg.a ? st[tg.a.id] : null} t={t} sel={sel === tg.id} compact={compact} onSelect={onSelect} sample={sample} />)}
      <div className="absolute flex flex-col gap-1 rounded-xl border bg-card/90 p-1 shadow-sm backdrop-blur" style={{ bottom: insets.bottom - 8, right: insets.right - 4 }}>
        <ZoomBtn label="Rapprocher" onClick={() => zoomBy(1.25)}><Plus /></ZoomBtn>
        <ZoomBtn label="Éloigner" onClick={() => zoomBy(0.8)}><Minus /></ZoomBtn>
        <ZoomBtn label="Recentrer la ville" onClick={() => setView({ z: 1, px: 0, py: 0 })}><LocateFixed /></ZoomBtn>
      </div>
    </div>
  )
}

function ZoomBtn({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>{children}</Button></TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  )
}

function NameTag({ tag, s, t, sel, compact, onSelect, sample }: { tag: { id: string; x: number; y: number; a: Agent | null }; s: AgentState | null; t: number; sel: boolean; compact: boolean; onSelect: (id: string | null) => void; sample: boolean }) {
  const a = tag.a
  if (!a) return null
  if (!s) return null
  const annot = !compact && (s.k === "exec" || s.k === "think" || s.k === "wait")
  const diffs = sample ? DIFFS.filter((d) => d.a === a.id && d.t <= t) : []
  const detail = s.k === "done" ? `a remis à ${fmt(s.since)}` : s.k === "bad" ? "interrompu par Ctrl+C, sans remise" : `${s.label} · depuis ${dur(t - s.since)}`
  const nNames = gardenAt(a, t).length
  const context = contextAt(a, t)
  const health = `contexte ${context.estimated ? "≈ " : ""}${tok(context.tokens)} jetons · ` + (harvested(a, t) ? `jardin récolté (${nNames} nom${nNames > 1 ? "s" : ""} définis)` : `${nNames} nom${nNames > 1 ? "s" : ""} au jardin`)
  /* sous-agents lancés sans place libre dans la ville : le lien existe, la route n'a pas pu être tracée */
  const over = (OVERFLOW[a.id] ?? []).map((id) => byId[id]).filter((k) => k && k.start <= t)
  return (
    <div className="absolute flex -translate-x-1/2 -translate-y-full flex-col items-center gap-1" style={{ left: tag.x, top: tag.y }}>
      {diffs.length > 0 && (
        <div className="rounded-md border border-dashed border-[var(--sample)] bg-card/95 px-1.5 text-[13px] text-[var(--sample)]">{diffs.map((d) => d.plus === undefined ? `${d.file} · exemple` : `${d.file.split("/").pop()} +${d.plus} −${d.minus}`).join(" · ")}</div>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" onClick={() => onSelect(a.id)} aria-pressed={sel}
            className={"flex items-center gap-1.5 rounded-full border bg-card/95 py-1 pr-2.5 pl-1.5 text-[14px] leading-none font-semibold whitespace-nowrap shadow-[0_1px_2px_var(--shadow)] backdrop-blur transition hover:-translate-y-px focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none " + (sel ? "border-foreground ring-2 ring-foreground/15" : "") + (s.k === "bad" ? " border-[var(--alert)]" : "")}>
            <span className="grid size-5 place-items-center rounded-full bg-muted text-muted-foreground"><RoleIcon role={a.role} className="size-3" /></span>
            {a.name}
            <StateGlyph s={s} />
            {over.length > 0 && <span className="rounded-full bg-muted px-1.5 text-[12px] font-medium text-muted-foreground">+{over.length}</span>}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top"><div>{detail}</div><div className="opacity-75">{health}</div>{over.length > 0 && <div className="opacity-75">+{over.length} lancé{over.length > 1 ? "s" : ""} sans place dans la ville : {over.map((k) => k.name).join(", ")}</div>}</TooltipContent>
      </Tooltip>
      {annot && <div className="max-w-[180px] truncate rounded-md bg-card/80 px-1.5 text-[13px] leading-5 text-muted-foreground">{short(s.label, 28)}</div>}
    </div>
  )
}

export function StateGlyph({ s, className = "size-3.5" }: { s: AgentState; className?: string }) {
  if (s.k === "done") return <Check className={className + " text-[var(--done)]"} strokeWidth={3} />
  if (s.k === "bad") return <OctagonX className={className + " text-[var(--alert)]"} strokeWidth={2.5} />
  if (s.k === "wait") return <Hourglass className={className + " text-[var(--wait)]"} strokeWidth={2.5} />
  return <span className="relative inline-block size-2 rounded-full" style={{ background: s.k === "exec" ? "var(--work)" : "var(--think)" }} />
}

/* Étiquette d'une branche : un clic ouvre sa fiche ; l'infobulle rappelle ce que montrent pont, étages et hachures. */
function ForkTag({ tag, f, t, compact, sel, onSelect }: { tag: { x: number; y: number }; f: Fork; t: number; compact: boolean; sel: boolean; onSelect: (id: string | null) => void }) {
  const s = forkState(f, t), done = s.k === "done"
  const border = f.sample ? "border-dashed border-[var(--sample)] hover:bg-[var(--sample-soft)]" : "hover:bg-muted"
  const selected = f.sample ? "border-solid bg-[var(--sample-soft)] ring-[var(--sample)]" : "border-foreground bg-card ring-foreground/15"
  return (
    <div className="absolute flex -translate-x-1/2 -translate-y-full flex-col items-center gap-0.5" style={{ left: tag.x, top: tag.y }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" onClick={() => onSelect(f.id)} aria-pressed={sel} aria-label={compact ? `${f.name}, branche${f.sample ? " d’exemple" : ""}` : undefined}
            className={"flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-2 text-[14px] leading-none font-semibold whitespace-nowrap shadow-[0_1px_2px_var(--shadow)] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 " + border + (sel ? " ring-2 " + selected : " bg-card/95")}>
            {!compact && f.name}
            <StateGlyph s={s} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-[280px]">
          <div><b>{f.name}</b> · branche{f.sample ? " d’exemple" : ""} de {holderName(f.parent)}. {done ? `A remis à ${fmt(f.end)}.` : s.k === "bad" ? s.label : "Au travail."}</div>
          <div className="mt-1 opacity-75">Le pont la relie à son parent, à la hauteur du repère d'où elle part. Cliquez pour sa fiche.</div>
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

/* La halle : une ligne par espace partagé, version et remplissage ; les droits en cours au survol. */
function HallCard({ tag, t, compact, sel, onSelect }: { tag: { x: number; y: number }; t: number; compact: boolean; sel: boolean; onSelect: (id: string | null) => void }) {
  const border = EXAMPLE.spaces ? "border-dashed border-[var(--sample)] hover:bg-[var(--sample-soft)]" : "hover:bg-muted"
  const selected = EXAMPLE.spaces ? "bg-[var(--sample-soft)] ring-[var(--sample)]" : "bg-card ring-foreground/15"
  if (compact) {
    const top = SPACES.map((sp) => ({ sp, st: spaceAt(sp, t) })).sort((a, b) => b.st.ratio - a.st.ratio)[0]
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" onClick={() => onSelect(HALL_ID)} aria-pressed={sel} className={"absolute flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] leading-none whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50 " + border + (sel ? " ring-2 " + selected : " bg-card/95")} style={{ left: tag.x, top: tag.y }}>
            <span className="font-semibold">Halle</span>
            <span className={top.st.ratio > 0.6 ? "font-semibold text-[var(--work)]" : "text-muted-foreground"}>{top.sp.name} {top.st.version ? top.st.bytes === undefined ? "—" : pctOf(top.st.ratio) : "vide"}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-[260px]">
          <div><b>Halle{EXAMPLE.spaces ? ", exemple" : ""}.</b> Un étal par espace partagé.</div>
          {SPACES.map((sp) => { const st = spaceAt(sp, t); return <div key={sp.name} className="opacity-80">{sp.name} · v{st.version} · {st.version ? st.bytes === undefined ? "—" : pctOf(st.ratio) : "vide"}</div> })}
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <div onClick={() => onSelect(HALL_ID)} className={"lot absolute w-[190px] -translate-x-1/2 cursor-pointer rounded-xl border px-2.5 py-1.5 text-[13px] leading-tight shadow-[0_1px_2px_var(--shadow)] " + border + (sel ? " ring-2 " + selected : " bg-card/95")} style={{ left: tag.x, top: tag.y }}>
      <button type="button" aria-pressed={sel} onClick={(e) => { e.stopPropagation(); onSelect(HALL_ID) }} className="mb-0.5 rounded text-left font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring/50">Halle <span className={"font-normal " + (EXAMPLE.spaces ? "text-[var(--sample)]" : "text-muted-foreground")}>espaces partagés{EXAMPLE.spaces && " · exemple"}</span></button>
      {SPACES.map((sp) => {
        const st = spaceAt(sp, t), hot = st.ratio > 0.6
        const live = Object.entries(sp.rights as Record<string, Right>).filter(([id]) => rightLive(id, t))
        const by: Record<Right, string[]> = { write: [], append: [], read: [] }
        for (const [id, r] of live) by[r].push(holderName(id))
        return (
          <Tooltip key={sp.name}>
            <TooltipTrigger asChild>
              <div tabIndex={0} className="flex items-baseline gap-1.5 rounded py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                <span className="font-mono">{sp.name}</span>
                <span className="ml-auto text-muted-foreground tabular-nums">v{st.version}</span>
                <span className={"w-12 text-right tabular-nums " + (hot ? "font-semibold text-[var(--work)]" : "text-muted-foreground")}>{st.version ? st.bytes === undefined ? "—" : pctOf(st.ratio) : "vide"}</span>
              </div>
            </TooltipTrigger>
            <TooltipContent side="right" className="max-w-[280px]">
              <div>{st.version ? `${st.bytes === undefined ? "Taille non journalisée" : EXAMPLE.spaces ? `${Math.round(st.bytes / 1024)} Kio sur 1 024` : `${st.bytes} octets sur 1 Mio`}${st.last ? `, dernier dépôt par ${holderName(st.last.a)} à ${fmt(st.last.t)}` : ""}.` : "Aucun dépôt pour l'instant."}{hot ? " Plus de 60 % de la limite : à surveiller." : ""}</div>
              <div className="mt-1 opacity-75">{live.length ? (["write", "append", "read"] as Right[]).filter((r) => by[r].length).map((r) => `${RIGHT_NAME[r]} : ${by[r].join(", ")}`).join(" · ") : "Aucun droit en cours : ils sont retirés quand l'agent s'arrête."}</div>
            </TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
const pctOf = (r: number) => (r * 100 < 1 ? "< 1 %" : Math.round(r * 100) + " %")

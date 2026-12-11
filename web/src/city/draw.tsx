import type { ReactNode } from "react"
import type { Kind } from "../data"
import type { Bed, Lot, LotRole } from "./scene"

/* Projection isométrique : lumière en haut à gauche, sommet clair, face gauche moyenne, face droite sombre. */
export const C = Math.cos(Math.PI / 6)
export type V3 = [number, number, number]
export type G = { u: number; ox: number; oy: number }
export const P = (g: G, x: number, y: number, z = 0): [number, number] => [g.ox + (x - y) * C * g.u, g.oy + (x + y) * 0.5 * g.u - z * g.u]
const pts = (g: G, v: V3[]) => v.map(([x, y, z]) => P(g, x, y, z).map((n) => n.toFixed(1)).join(",")).join(" ")

export const poly = (g: G, v: V3[], fill: string, stroke = "var(--wall-line)", extra: Record<string, unknown> = {}) => (
  <polygon points={pts(g, v)} fill={fill} stroke={stroke} strokeWidth={0.8} strokeLinejoin="round" {...extra} />
)

const WALL = { t: "var(--wall-t)", l: "var(--wall-l)", r: "var(--wall-r)" }
function box(g: G, x: number, y: number, w: number, d: number, z0: number, h: number, c = WALL): ReactNode[] {
  const z1 = z0 + h
  return [
    poly(g, [[x + w, y, z0], [x + w, y + d, z0], [x + w, y + d, z1], [x + w, y, z1]], c.r),
    poly(g, [[x, y + d, z0], [x + w, y + d, z0], [x + w, y + d, z1], [x, y + d, z1]], c.l),
    poly(g, [[x, y, z1], [x + w, y, z1], [x + w, y + d, z1], [x, y + d, z1]], c.t),
  ]
}
/* toit à deux pans, faîtage parallèle à x : le pan avant regarde la rue */
function gableX(g: G, x: number, y: number, w: number, d: number, z: number, rh: number, o = 0.14): ReactNode[] {
  const x0 = x - o, x1 = x + w + o, y0 = y - o, y1 = y + d + o, yc = y + d / 2
  return [
    poly(g, [[x0, y0, z], [x1, y0, z], [x1, yc, z + rh], [x0, yc, z + rh]], "var(--roof-t)", "var(--roof-r)"),
    poly(g, [[x + w, y, z], [x + w, y + d, z], [x + w, yc, z + rh]], "var(--wall-r)"),
    poly(g, [[x0, y1, z], [x1, y1, z], [x1, yc, z + rh], [x0, yc, z + rh]], "var(--roof-l)", "var(--roof-r)"),
  ]
}
/* faîtage parallèle à y : la mairie présente son pignon à la place */
function gableY(g: G, x: number, y: number, w: number, d: number, z: number, rh: number, o = 0.16): ReactNode[] {
  const x0 = x - o, x1 = x + w + o, y0 = y - o, y1 = y + d + o, xc = x + w / 2
  return [
    poly(g, [[x0, y0, z], [x0, y1, z], [xc, y1, z + rh], [xc, y0, z + rh]], "var(--roof-t)", "var(--roof-r)"),
    poly(g, [[x, y + d, z], [x + w, y + d, z], [xc, y + d, z + rh]], "var(--wall-l)"),
    poly(g, [[x1, y0, z], [x1, y1, z], [xc, y1, z + rh], [xc, y0, z + rh]], "var(--roof-r)", "var(--roof-r)"),
  ]
}
function pyramid(g: G, x: number, y: number, w: number, d: number, z: number, rh: number, o = 0.14): ReactNode[] {
  const a: V3 = [x + w / 2, y + d / 2, z + rh]
  const c00: V3 = [x - o, y - o, z], c10: V3 = [x + w + o, y - o, z], c01: V3 = [x - o, y + d + o, z], c11: V3 = [x + w + o, y + d + o, z]
  return [
    poly(g, [c00, c10, a], "var(--roof-t)", "var(--roof-r)"),
    poly(g, [c00, c01, a], "var(--roof-t)", "var(--roof-r)"),
    poly(g, [c10, c11, a], "var(--roof-r)", "var(--roof-r)"),
    poly(g, [c01, c11, a], "var(--roof-l)", "var(--roof-r)"),
  ]
}
/* fenêtres posées sur la face gauche (y = y+d) ou droite (x = x+w) */
const winL = (g: G, x: number, y: number, w: number, d: number, z0: number, h: number, a1: number, a2: number, b1: number, b2: number, fill: string) =>
  poly(g, [[x + a1 * w, y + d, z0 + b1 * h], [x + a2 * w, y + d, z0 + b1 * h], [x + a2 * w, y + d, z0 + b2 * h], [x + a1 * w, y + d, z0 + b2 * h]], fill, "none")
const winR = (g: G, x: number, y: number, w: number, d: number, z0: number, h: number, a1: number, a2: number, b1: number, b2: number, fill: string) =>
  poly(g, [[x + w, y + a1 * d, z0 + b1 * h], [x + w, y + a2 * d, z0 + b1 * h], [x + w, y + a2 * d, z0 + b2 * h], [x + w, y + a1 * d, z0 + b2 * h]], fill, "none")

export type Look = { lit: boolean; grow: number; dim: boolean; floors?: number; cache?: number; sampleCache?: boolean }

/* Un étage = FLOOR_TOK jetons de contexte estimé. Les étages se posent entre le rez-de-chaussée et le toit. */
export const FH = 0.42
function storeys(g: G, x: number, y: number, w: number, d: number, z0: number, extra: number, on: string): ReactNode[] {
  if (extra <= 0.01) return []
  const out = box(g, x, y, w, d, z0, extra)
  const n = Math.ceil(extra / FH - 0.001)
  for (let i = 0; i < n; i++) {
    const zb = z0 + i * FH, hh = Math.min(FH, extra - i * FH)
    out.push(<polyline points={pts(g, [[x, y + d, zb], [x + w, y + d, zb], [x + w, y, zb]])} fill="none" stroke="var(--wall-line)" strokeWidth={1.1} />)
    if (hh < FH * 0.7) continue
    for (const a of [0.14, 0.43, 0.72]) out.push(winL(g, x, y, w, d, zb, hh, a, a + 0.14, 0.28, 0.74, on))
    for (const a of [0.22, 0.6]) out.push(winR(g, x, y, w, d, zb, hh, a, a + 0.18, 0.28, 0.74, on))
  }
  return out
}

/* Niveau de cache (exemple) : le bâtiment se remplit depuis le sol comme une cuve, jusqu'à la part du contexte relue depuis le
   cache au dernier appel. 97 % : presque toute la façade est violette, seule une frange en haut est neuve. La hauteur garde
   son sens (taille du contexte) ; le remplissage dit la part relue. Le chiffre est posé sur l'arête avant, à la ligne de niveau. */
export function cacheLevel(g: G, x: number, y: number, w: number, d: number, H: number, share = 0, sample = true): ReactNode[] {
  if (!(share > 0.005) || H <= 0.05) return []
  const k = Math.min(1, share), z = H * k
  const faces: [number, number, number][][] = [
    [[x, y + d, 0], [x + w, y + d, 0], [x + w, y + d, z], [x, y + d, z]],
    [[x + w, y, 0], [x + w, y + d, 0], [x + w, y + d, z], [x + w, y, z]],
  ]
  const out: ReactNode[] = []
  const tone = sample ? "var(--sample)" : "var(--think)"
  for (const f of faces) out.push(poly(g, f, tone, "none", { fillOpacity: 0.3 }), poly(g, f, sample ? "url(#hatchO)" : "url(#hatchCache)", "none"))
  out.push(<polyline points={pts(g, [[x, y + d, z], [x + w, y + d, z], [x + w, y, z]])} fill="none" stroke={tone} strokeWidth={Math.max(2, g.u * 0.1)} strokeLinejoin="round" />)
  const [cx, cy] = P(g, x + w, y + d, z), fs = Math.max(10, Math.min(13, g.u * 0.45)), label = `${Math.round(k * 100)} %`
  const tw = label.length * fs * 0.62 + 8, th = fs + 5
  out.push(<g pointerEvents="none"><rect x={cx - tw / 2} y={cy - th / 2} width={tw} height={th} rx={th / 2} fill={tone} /><text x={cx} y={cy + fs * 0.36} textAnchor="middle" fontSize={fs} fontWeight={700} fill="var(--primary-foreground, #fff)" style={{ fontVariantNumeric: "tabular-nums" }}>{label}</text></g>)
  return out
}

/* Chaque rôle a son bâtiment. La croissance (grow) fait sortir le bâtiment de terre ; les étages suivent le contexte. */
export function building(g: G, L: Lot, look: Look): ReactNode[] {
  const { x, y, w, d } = L
  const s = Math.max(0.02, look.grow)
  const ex = (look.floors ?? 0) * FH
  const on = look.lit ? "var(--win-on)" : "var(--win-off)"
  const out: ReactNode[] = []
  if (L.role === "hall") {
    const h0 = 1.9 * s
    out.push(...box(g, x, y, w, d, 0, h0))
    for (const a of [0.12, 0.34, 0.66]) out.push(winR(g, x, y, w, d, 0, h0, a, a + 0.14, 0.35, 0.78, on))
    out.push(winR(g, x, y, w, d, 0, h0, 0.84, 0.95, 0.35, 0.78, on))
    out.push(winR(g, x, y, w, d, 0, h0, 0.47, 0.56, 0, 0.55, "var(--roof-r)"))
    for (const a of [0.14, 0.42, 0.7]) out.push(winL(g, x, y, w, d, 0, h0, a, a + 0.14, 0.38, 0.78, on))
    out.push(...storeys(g, x, y, w, d, h0, ex, on), ...cacheLevel(g, x, y, w, d, h0 + ex, look.cache, look.sampleCache))
    const h = h0 + ex
    out.push(...gableY(g, x, y, w, d, h, 0.95 * s))
    const tx = x + w / 2 - 0.55, ty = y + d / 2 - 0.55
    out.push(...box(g, tx, ty, 1.1, 1.1, h + 0.2 * s, 1.35 * s))
    out.push(winL(g, tx, ty, 1.1, 1.1, h + 0.2 * s, 1.35 * s, 0.22, 0.78, 0.42, 0.86, "var(--card)"))
    out.push(winR(g, tx, ty, 1.1, 1.1, h + 0.2 * s, 1.35 * s, 0.25, 0.75, 0.45, 0.8, on))
    out.push(...pyramid(g, tx, ty, 1.1, 1.1, h + 1.55 * s, 0.75 * s, 0.12))
  } else if (L.role === "search") {
    const h0 = 1.5 * s
    out.push(...box(g, x, y, w, d, 0, h0))
    for (const a of [0.1, 0.42, 0.74]) out.push(winL(g, x, y, w, d, 0, h0, a, a + 0.16, 0.25, 0.82, on))
    for (const a of [0.15, 0.6]) out.push(winR(g, x, y, w, d, 0, h0, a, a + 0.24, 0.3, 0.75, on))
    out.push(...storeys(g, x, y, w, d, h0, ex, on), ...cacheLevel(g, x, y, w, d, h0 + ex, look.cache, look.sampleCache))
    const h = h0 + ex
    out.push(poly(g, [[x, y + d, h], [x + w, y + d, h], [x + w, y + d, h - 0.14 * s], [x, y + d, h - 0.14 * s]], "var(--wall-r)", "none"))
    const [cxp, cyp] = P(g, x + w / 2, y + d / 2, h)
    const r = 0.9 * s * 1.2247 * g.u, ry = 0.9 * s * 0.7071 * g.u
    out.push(<path d={`M${cxp - r},${cyp} A${r},${r} 0 0 1 ${cxp + r},${cyp} A${r},${ry} 0 0 1 ${cxp - r},${cyp}Z`} fill="var(--roof-l)" stroke="var(--roof-r)" strokeWidth={0.8} />)
    out.push(<path d={`M${cxp - r * 0.78},${cyp - r * 0.3} A${r * 0.85},${r * 0.85} 0 0 1 ${cxp - r * 0.05},${cyp - r * 0.98}`} fill="none" stroke="var(--roof-t)" strokeWidth={Math.max(1.5, g.u * 0.12)} strokeLinecap="round" />)
    out.push(<path d={`M${cxp + r * 0.08},${cyp - r * 0.98} L${cxp + r * 0.42},${cyp - r * 0.82} L${cxp + r * 0.3},${cyp - r * 0.2} L${cxp + r * 0.02},${cyp - r * 0.32}Z`} fill={on} />)
  } else if (L.role === "dev") {
    const h0 = 1.35 * s
    out.push(...box(g, x, y, w, d, 0, h0))
    out.push(winL(g, x, y, w, d, 0, h0, 0.12, 0.52, 0, 0.66, "var(--roof-r)"))
    for (const b of [0.16, 0.33, 0.5]) out.push(poly(g, [[x + 0.12 * w, y + d, b * h0], [x + 0.52 * w, y + d, b * h0]], "none", "var(--roof-t)"))
    out.push(winL(g, x, y, w, d, 0, h0, 0.64, 0.88, 0.32, 0.72, on))
    out.push(winR(g, x, y, w, d, 0, h0, 0.2, 0.8, 0.4, 0.7, on))
    out.push(...storeys(g, x, y, w, d, h0, ex, on), ...cacheLevel(g, x, y, w, d, h0 + ex, look.cache, look.sampleCache))
    const h = h0 + ex
    /* toit en sheds : deux pans vitrés tournés vers la rue */
    for (const i of [0, 1]) {
      const sx = x + i * (w / 2), sw = w / 2
      out.push(poly(g, [[sx, y + d, h], [sx + sw, y + d, h], [sx + sw * 0.2, y + d, h + 0.7 * s]], "var(--wall-l)"))
      out.push(poly(g, [[sx + sw * 0.2, y, h + 0.7 * s], [sx + sw * 0.2, y + d, h + 0.7 * s], [sx + sw, y + d, h], [sx + sw, y, h]], "var(--roof-l)", "var(--roof-r)"))
      out.push(poly(g, [[sx + sw * 0.32, y + 0.25, h + 0.6 * s], [sx + sw * 0.32, y + d - 0.25, h + 0.6 * s], [sx + sw * 0.62, y + d - 0.25, h + 0.33 * s], [sx + sw * 0.62, y + 0.25, h + 0.33 * s]], on, "none"))
    }
    out.push(...box(g, x + w - 0.62, y + 0.28, 0.38, 0.38, h, 1.15 * s, { t: "var(--roof-t)", l: "var(--wall-r)", r: "var(--roof-r)" }))
  } else if (L.role === "review") {
    const bx = x + 0.3, by = y + 0.3, bw = w - 0.6
    const h0 = 2.55 * s
    out.push(...box(g, bx, by, bw, bw, 0, h0))
    out.push(winL(g, bx, by, bw, bw, 0, h0, 0.38, 0.62, 0, 0.26, "var(--roof-r)"))
    out.push(winL(g, bx, by, bw, bw, 0, h0, 0.38, 0.62, 0.5, 0.68, on))
    out.push(winR(g, bx, by, bw, bw, 0, h0, 0.38, 0.62, 0.5, 0.68, on))
    out.push(...storeys(g, bx, by, bw, bw, h0, ex, on), ...cacheLevel(g, bx, by, bw, bw, h0 + ex, look.cache, look.sampleCache))
    const h = h0 + ex
    out.push(...box(g, bx - 0.18, by - 0.18, bw + 0.36, bw + 0.36, h, 0.14 * s, { t: "var(--wall-t)", l: "var(--wall-r)", r: "var(--roof-r)" }))
    const ch = 0.62 * s
    out.push(...box(g, bx, by, bw, bw, h + 0.14 * s, ch))
    out.push(winL(g, bx, by, bw, bw, h + 0.14 * s, ch, 0.1, 0.9, 0.2, 0.85, on))
    out.push(winR(g, bx, by, bw, bw, h + 0.14 * s, ch, 0.1, 0.9, 0.2, 0.85, on))
    out.push(...pyramid(g, bx, by, bw, bw, h + 0.14 * s + ch, 0.68 * s, 0.2))
  } else if (L.role === "house") {
    const h0 = 1.4 * s
    out.push(...box(g, x, y, w, d, 0, h0))
    out.push(winL(g, x, y, w, d, 0, h0, 0.42, 0.58, 0, 0.55, "var(--roof-r)"))
    for (const a of [0.14, 0.7]) out.push(winL(g, x, y, w, d, 0, h0, a, a + 0.16, 0.4, 0.75, on))
    out.push(winR(g, x, y, w, d, 0, h0, 0.38, 0.62, 0.4, 0.75, on))
    out.push(...storeys(g, x, y, w, d, h0, ex, on), ...cacheLevel(g, x, y, w, d, h0 + ex, look.cache, look.sampleCache))
    out.push(...gableX(g, x, y, w, d, h0 + ex, 0.8 * s))
  }
  return out
}

/* point le plus haut, pour poser drapeau, badge et étiquette ; il monte avec les étages */
export const roofPoint = (g: G, L: Lot, grow = 1, floors = 0) => P(g, L.x + L.w / 2, L.y + L.d / 2, L.top * grow + floors * FH)

/* Jardin : une plante par nom défini, jusqu'à remplir le carré (4 × 3) ; au-delà, les plantes fleurissent.
   Rond : une variable. Pointu : une fonction ou une classe. */
export type Sprout = { k: "v" | "f"; grow: number; bloom: number }
export const BED_COLS = 4, BED_ROWS = 3
export function garden(g: G, b: Bed, plants: Sprout[], sample = false, cols = BED_COLS, rows = BED_ROWS): ReactNode[] {
  const out: ReactNode[] = []
  const edge = sample ? "var(--sample)" : "var(--bed-edge)"
  out.push(poly(g, [[b.x, b.y, 0], [b.x + b.w, b.y, 0], [b.x + b.w, b.y + b.d, 0], [b.x, b.y + b.d, 0]], sample ? "var(--sample-soft)" : "var(--bed)", edge, sample ? { strokeDasharray: "4 3" } : {}))
  const ps = Math.max(8, Math.min(15, g.u * 0.6))
  const spots = plants.slice(0, cols * rows).map((p, i) => {
    const c = i % cols, r = Math.floor(i / cols)
    return { p, wx: b.x + (b.w * (c + 0.5)) / cols, wy: b.y + (b.d * (r + 0.5)) / rows }
  }).sort((m, n) => m.wx + m.wy - (n.wx + n.wy))
  for (const { p, wx, wy } of spots) {
    const [x, y] = P(g, wx, wy)
    const k = Math.max(0.05, p.grow)
    const leaf = sample ? "var(--sample)" : p.k === "f" ? "var(--leaf-2)" : "var(--leaf)"
    out.push(
      <g transform={`translate(${x.toFixed(1)},${y.toFixed(1)}) scale(${k.toFixed(3)})`} opacity={sample ? 0.7 : 1}>
        <ellipse cx={ps * 0.08} cy={0} rx={ps * 0.42} ry={ps * 0.16} fill="var(--shadow)" />
        {p.k === "f" ? (
          <path d={`M0,${-ps * 1.15} L${ps * 0.36},${-ps * 0.05} Q0,${ps * 0.06} ${-ps * 0.36},${-ps * 0.05}Z`} fill={leaf} stroke="var(--leaf-line)" strokeWidth={0.7} />
        ) : (
          <>
            <circle cx={0} cy={-ps * 0.42} r={ps * 0.42} fill={leaf} stroke="var(--leaf-line)" strokeWidth={0.7} />
            <circle cx={-ps * 0.12} cy={-ps * 0.54} r={ps * 0.16} fill="var(--leaf-hi)" opacity={sample ? 0 : 0.9} />
          </>
        )}
        {p.bloom > 0 && (
          <g opacity={Math.min(1, p.bloom)}>
            <circle cx={ps * 0.16} cy={-ps * (p.k === "f" ? 0.62 : 0.58)} r={ps * 0.17} fill="var(--bloom)" stroke="var(--leaf-line)" strokeWidth={0.6} />
            <circle cx={ps * 0.16} cy={-ps * (p.k === "f" ? 0.62 : 0.58)} r={ps * 0.06} fill="var(--work)" />
          </g>
        )}
      </g>,
    )
  }
  return out
}

/* L'habitant : un petit robot dont la pose et les yeux disent l'état. */
export function Bot({ x, y, s, kind, pose }: { x: number; y: number; s: number; kind: Kind; pose: "stand" | "sit" | "wave" }) {
  const col = kind === "exec" ? "var(--work)" : kind === "think" ? "var(--think)" : kind === "wait" ? "var(--wait)" : kind === "done" ? "var(--done)" : "var(--muted-foreground)"
  const sit = pose === "sit"
  const by = sit ? y - s * 0.16 : y
  const sw = Math.max(1, s * 0.05)
  const eyes =
    pose === "wave" ? (
      <g fill="none" stroke={col} strokeWidth={sw * 1.2} strokeLinecap="round">
        <path d={`M${x - s * 0.13},${by - s * 0.76} q${s * 0.05},${-s * 0.07} ${s * 0.1},0`} />
        <path d={`M${x + s * 0.03},${by - s * 0.76} q${s * 0.05},${-s * 0.07} ${s * 0.1},0`} />
      </g>
    ) : kind === "wait" ? (
      <g stroke={col} strokeWidth={sw * 1.2} strokeLinecap="round">
        <line x1={x - s * 0.13} x2={x - s * 0.04} y1={by - s * 0.77} y2={by - s * 0.77} />
        <line x1={x + s * 0.04} x2={x + s * 0.13} y1={by - s * 0.77} y2={by - s * 0.77} />
      </g>
    ) : kind === "think" ? (
      <g fill={col}>
        <circle cx={x - s * 0.06} cy={by - s * 0.81} r={s * 0.045} />
        <circle cx={x + s * 0.1} cy={by - s * 0.81} r={s * 0.045} />
      </g>
    ) : (
      <g fill={col}>
        <rect x={x - s * 0.14} y={by - s * 0.8} width={s * 0.09} height={s * 0.06} rx={s * 0.02} />
        <rect x={x + s * 0.05} y={by - s * 0.8} width={s * 0.09} height={s * 0.06} rx={s * 0.02} />
      </g>
    )
  return (
    <g>
      <ellipse cx={x} cy={y} rx={s * 0.34} ry={s * 0.12} fill="var(--shadow)" />
      {sit && (
        <g fill="var(--trunk)">
          <rect x={x - s * 0.46} y={y - s * 0.24} width={s * 0.92} height={s * 0.08} rx={s * 0.03} />
          <rect x={x - s * 0.4} y={y - s * 0.17} width={s * 0.06} height={s * 0.17} />
          <rect x={x + s * 0.34} y={y - s * 0.17} width={s * 0.06} height={s * 0.17} />
        </g>
      )}
      <rect x={x - s * 0.19} y={by - s * (sit ? 0.42 : 0.55)} width={s * 0.38} height={s * (sit ? 0.36 : 0.5)} rx={s * 0.13} fill="var(--bot)" stroke="var(--bot-line)" strokeWidth={sw} />
      {pose === "wave" && <path d={`M${x + s * 0.17},${by - s * 0.42} q${s * 0.2},${-s * 0.12} ${s * 0.22},${-s * 0.4}`} fill="none" stroke="var(--bot-line)" strokeWidth={sw * 1.6} strokeLinecap="round" />}
      <line x1={x} x2={x} y1={by - s * 0.98} y2={by - s * 1.12} stroke="var(--bot-line)" strokeWidth={sw} />
      <circle cx={x} cy={by - s * 1.14} r={s * 0.055} fill={col} stroke="var(--bot-line)" strokeWidth={sw * 0.7} />
      <rect x={x - s * 0.27} y={by - s * 0.99} width={s * 0.54} height={s * 0.42} rx={s * 0.16} fill="var(--bot)" stroke="var(--bot-line)" strokeWidth={sw} />
      <rect x={x - s * 0.2} y={by - s * 0.9} width={s * 0.4} height={s * 0.24} rx={s * 0.1} fill="var(--visor)" />
      {eyes}
      {kind === "think" && (
        <g>
          <circle cx={x + s * 0.34} cy={by - s * 1.12} r={s * 0.04} fill="var(--card)" stroke="var(--think)" strokeWidth={sw * 0.8} />
          <circle cx={x + s * 0.44} cy={by - s * 1.26} r={s * 0.06} fill="var(--card)" stroke="var(--think)" strokeWidth={sw * 0.8} />
          <rect x={x + s * 0.42} y={by - s * 1.68} width={s * 0.66} height={s * 0.34} rx={s * 0.17} fill="var(--card)" stroke="var(--think)" strokeWidth={sw * 0.8} />
          {[0, 1, 2].map((i) => (
            <circle key={i} className="thinkdot" style={{ animationDelay: i * 0.25 + "s" }} cx={x + s * (0.58 + i * 0.17)} cy={by - s * 1.51} r={s * 0.045} fill="var(--think)" />
          ))}
        </g>
      )}
      {kind === "wait" && (
        <g transform={`translate(${x + s * 0.32},${by - s * 1.5}) scale(${s / 40})`} fill="var(--card)" stroke="var(--wait)" strokeWidth={2.4} strokeLinejoin="round">
          <path d="M0,0 h14 M0,20 h14 M2,0 c0,7 10,7 10,10 c0,3 -10,3 -10,10 M12,0 c0,7 -10,7 -10,10 c0,3 10,3 10,10" fill="none" />
          <path d="M4,17 h6 l-3,-4z" fill="var(--wait)" stroke="none" />
        </g>
      )}
    </g>
  )
}

export function Tree({ x, y, s, kind }: { x: number; y: number; s: number; kind: 0 | 1 }) {
  return (
    <g>
      <ellipse cx={x + s * 0.12} cy={y} rx={s * 0.42} ry={s * 0.15} fill="var(--shadow)" />
      <rect x={x - s * 0.05} y={y - s * 0.4} width={s * 0.1} height={s * 0.42} rx={s * 0.03} fill="var(--trunk)" />
      {kind === 0 ? (
        <>
          <circle cx={x} cy={y - s * 0.78} r={s * 0.46} fill="var(--tree-2)" />
          <circle cx={x - s * 0.1} cy={y - s * 0.86} r={s * 0.34} fill="var(--tree)" />
        </>
      ) : (
        <>
          <path d={`M${x},${y - s * 1.45} L${x + s * 0.36},${y - s * 0.34} Q${x},${y - s * 0.22} ${x - s * 0.36},${y - s * 0.34}Z`} fill="var(--tree-2)" />
          <path d={`M${x},${y - s * 1.45} L${x - s * 0.36},${y - s * 0.34} Q${x - s * 0.15},${y - s * 0.3} ${x},${y - s * 0.31}Z`} fill="var(--tree)" />
        </>
      )}
    </g>
  )
}

export function Envelope({ x, y, s, back }: { x: number; y: number; s: number; back?: boolean }) {
  return (
    <g>
      <ellipse cx={x} cy={y + s * 0.55} rx={s * 0.3} ry={s * 0.09} fill="var(--shadow)" />
      <rect x={x - s * 0.32} y={y - s * 0.22} width={s * 0.64} height={s * 0.44} rx={s * 0.06} fill="var(--card)" stroke="var(--foreground)" strokeWidth={1.2} />
      <path d={`M${x - s * 0.3},${y - s * 0.19} L${x},${y + s * 0.04} L${x + s * 0.3},${y - s * 0.19}`} fill="none" stroke="var(--foreground)" strokeWidth={1.2} strokeLinejoin="round" />
      {back && <circle cx={x + s * 0.32} cy={y - s * 0.22} r={s * 0.13} fill="var(--done)" stroke="var(--card)" strokeWidth={1.5} />}
    </g>
  )
}

/* ---------- annexes et halle ---------- */
const SW = { t: "var(--sample-soft)", l: "var(--sample-soft)", r: "var(--sample-wall)" }
const sdash = { strokeDasharray: "4 3" }
function sbox(g: G, x: number, y: number, w: number, d: number, z0: number, h: number, sample: boolean, fill?: string): ReactNode[] {
  const z1 = z0 + h, st = sample ? "var(--sample)" : "var(--wall-line)"
  const tone = sample ? SW : WALL, dash = sample ? sdash : {}
  return [
    poly(g, [[x + w, y, z0], [x + w, y + d, z0], [x + w, y + d, z1], [x + w, y, z1]], fill ?? tone.r, st, dash),
    poly(g, [[x, y + d, z0], [x + w, y + d, z0], [x + w, y + d, z1], [x, y + d, z1]], fill ?? tone.l, st, dash),
    poly(g, [[x, y, z1], [x + w, y, z1], [x + w, y + d, z1], [x, y + d, z1]], tone.t, st, dash),
  ]
}

/* Hauteur du rez-de-chaussée de chaque bâtiment (voir building) : l'annexe d'une branche reprend celle de son parent,
   pour que ses étages hérités soient à la hauteur des étages du parent au moment du départ. */
export const BASE_H: Record<LotRole, number> = { hall: 1.9, search: 1.5, dev: 1.35, review: 2.55, house: 1.4, warehouse: 0.5 }
const BRIDGE_H = 0.36

/* Annexe d'une branche : rez-de-chaussée à la hauteur de celui du parent, puis les étages hérités (la conversation copiée au
   départ : hachurés), puis ses propres étages, puis le toit. Le niveau de cache remplit l'annexe comme les autres bâtiments. */
export function annex(g: G, L: { x: number; y: number; w: number; d: number }, k: number, inherited: number, own: number, lit: boolean, base: number, sample: boolean, cacheShare = 0, cacheSample = sample): ReactNode[] {
  const { x, y, w, d } = L
  const s = Math.max(0.02, k)
  const h0 = base * s, hi = inherited * FH * s, ho = own * FH
  const on = lit ? "var(--win-on)" : "var(--win-off)"
  const out: ReactNode[] = [...sbox(g, x, y, w, d, 0, h0, sample)]
  out.push(winL(g, x, y, w, d, 0, h0, 0.4, 0.6, 0, 0.45, sample ? "var(--sample)" : on))
  out.push(winR(g, x, y, w, d, 0, h0, 0.3, 0.7, 0.4, 0.75, on))
  if (hi > 0.01) out.push(...sbox(g, x, y, w, d, h0, hi, sample, sample ? "url(#hatch)" : "var(--think-soft)"))
  if (ho > 0.01) {
    out.push(...sbox(g, x, y, w, d, h0 + hi, ho, sample))
    const n = Math.ceil(ho / FH - 0.001)
    for (let i = 0; i < n; i++) {
      const zb = h0 + hi + i * FH, hh = Math.min(FH, ho - i * FH)
      if (hh < FH * 0.7) continue
      for (const a of [0.2, 0.6]) out.push(winL(g, x, y, w, d, zb, hh, a, a + 0.18, 0.28, 0.74, on))
      out.push(winR(g, x, y, w, d, zb, hh, 0.4, 0.6, 0.28, 0.74, on))
    }
  }
  out.push(...cacheLevel(g, x, y, w, d, h0 + hi + ho, cacheShare, cacheSample))
  const z = h0 + hi + ho, o = 0.12, yc = y + d / 2, rh = 0.6 * s
  if (!sample) return [...out, ...gableX(g, x, y, w, d, z, rh, o)]
  out.push(poly(g, [[x - o, y - o, z], [x + w + o, y - o, z], [x + w + o, yc, z + rh], [x - o, yc, z + rh]], "var(--sample-soft)", "var(--sample)", sdash))
  out.push(poly(g, [[x + w, y, z], [x + w, y + d, z], [x + w, yc, z + rh]], "var(--sample-wall)", "var(--sample)", sdash))
  out.push(poly(g, [[x - o, y + d + o, z], [x + w + o, y + d + o, z], [x + w + o, yc, z + rh], [x - o, yc, z + rh]], "var(--sample-roof)", "var(--sample)", sdash))
  return out
}
export const annexTop = (inherited: number, own: number, k: number, base: number) => base * k + inherited * FH * k + own * FH + 0.6 * k

/* Pont d'une branche : passerelle couverte, hachurée comme les étages hérités, du parent (A) vers l'annexe (B).
   Son dessus est à la hauteur du repère : tout ce qui est dessous a été copié au départ. k la fait sortir du parent. */
export function bridge(g: G, A: [number, number], B: [number, number], zTop: number, k: number, sample: boolean): ReactNode[] {
  const E: [number, number] = [A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k]
  const hw = 0.2, n = [hw, hw], z0 = zTop - BRIDGE_H, z1 = zTop
  const a1: V3 = [A[0] + n[0], A[1] + n[1], z1], e1: V3 = [E[0] + n[0], E[1] + n[1], z1], a2: V3 = [A[0] - n[0], A[1] - n[1], z1], e2: V3 = [E[0] - n[0], E[1] - n[1], z1]
  const st = sample ? "var(--sample)" : "var(--roof-r)", dash = sample ? sdash : {}
  return [
    poly(g, [[a1[0], a1[1], z0], [e1[0], e1[1], z0], e1, a1], sample ? "url(#hatch)" : "var(--wall-l)", st, dash),
    poly(g, [a2, e2, e1, a1], sample ? "var(--sample-roof)" : "var(--roof-t)", st, dash),
    <polyline points={pts(g, [[a1[0], a1[1], z0], [e1[0], e1[1], z0]])} fill="none" stroke={st} strokeWidth={1.6} />,
  ]
}
export const BRIDGE_MID = BRIDGE_H / 2

/* Repère (checkpoint) : un trait pointillé autour du parent, à la hauteur de son contexte au moment du repère. */
export function mark(g: G, L: { x: number; y: number; w: number; d: number }, z: number, sample: boolean): ReactNode[] {
  const { x, y, w, d } = L
  return [<polyline points={pts(g, [[x, y + d, z], [x + w, y + d, z], [x + w, y, z]])} fill="none" stroke={sample ? "var(--sample)" : "var(--think)"} strokeWidth={2} strokeDasharray={sample ? "5 3" : undefined} strokeLinecap="round" />]
}

/* Étal de la halle : comptoir sous auvent rayé ; à côté, la pile de cagettes monte avec la taille de l'espace,
   jusqu'au cadre pointillé qui marque la limite (1 Mio). */
export const STACK_H = 1.5
export function stall(g: G, S: { x: number; y: number; w: number; d: number; crate: { x: number; y: number; w: number; d: number } }, ratio: number, tone: string, k: number, sample: boolean): ReactNode[] {
  const { x, y, w, d } = S
  const s = Math.max(0.02, k)
  const out: ReactNode[] = [...sbox(g, x, y, w, d, 0, 0.42 * s, sample)]
  /* montants et auvent */
  for (const px of [x + 0.04, x + w - 0.1]) out.push(...sbox(g, px, y, 0.06, 0.06, 0, 1.15 * s, sample))
  const za = 1.15 * s, zb = 0.82 * s
  const stripes = 5, edge = sample ? "var(--sample)" : "var(--done)"
  for (let i = 0; i < stripes; i++) {
    const a0 = x - 0.05 + ((w + 0.1) * i) / stripes, a1 = x - 0.05 + ((w + 0.1) * (i + 1)) / stripes
    out.push(poly(g, [[a0, y - 0.05, za], [a1, y - 0.05, za], [a1, y + d + 0.15, zb], [a0, y + d + 0.15, zb]], i % 2 ? "var(--card)" : edge, edge, { strokeWidth: 0.6 }))
  }
  /* cadre de la limite, puis la pile */
  const c = S.crate, hl = STACK_H * s, hc = Math.min(1, ratio) * STACK_H * s
  const frame = (pts: V3[]) => <polyline points={pts.map(([px, py, pz]) => P(g, px, py, pz).map((n) => n.toFixed(1)).join(",")).join(" ")} fill="none" stroke={edge} strokeWidth={1} strokeDasharray="3 3" />
  out.push(frame([[c.x, c.y + c.d, hl], [c.x + c.w, c.y + c.d, hl], [c.x + c.w, c.y, hl], [c.x, c.y, hl], [c.x, c.y + c.d, hl]]))
  out.push(frame([[c.x, c.y + c.d, 0], [c.x, c.y + c.d, hl]]), frame([[c.x + c.w, c.y + c.d, 0], [c.x + c.w, c.y + c.d, hl]]), frame([[c.x + c.w, c.y, 0], [c.x + c.w, c.y, hl]]))
  if (hc > 0.01) {
    const wood = { t: "var(--crate-t)", l: tone === "var(--work)" ? "var(--work-soft)" : "var(--crate-l)", r: tone === "var(--work)" ? "var(--work)" : "var(--crate-r)" }
    out.push(...box(g, c.x, c.y, c.w, c.d, 0, hc, wood))
    for (let z = 0.25; z < hc - 0.05; z += 0.25) out.push(<polyline points={pts(g, [[c.x, c.y + c.d, z], [c.x + c.w, c.y + c.d, z], [c.x + c.w, c.y, z]])} fill="none" stroke="var(--wall-line)" strokeWidth={0.8} />)
  }
  return out
}

/* Cagette en route vers un étal */
export function Crate({ x, y, s, sample }: { x: number; y: number; s: number; sample: boolean }) {
  const edge = sample ? "var(--sample)" : "var(--done)"
  return (
    <g>
      <ellipse cx={x} cy={y + s * 0.55} rx={s * 0.3} ry={s * 0.09} fill="var(--shadow)" />
      <rect x={x - s * 0.3} y={y - s * 0.22} width={s * 0.6} height={s * 0.44} rx={s * 0.05} fill="var(--crate-l)" stroke={edge} strokeWidth={1.2} />
      <path d={`M${x - s * 0.3},${y} h${s * 0.6}`} stroke={edge} strokeWidth={1} />
    </g>
  )
}

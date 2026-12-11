import { LOTS, ROADS, ANNEXES, HALL, PLAZA, BOARD, TREES, LAMPS } from "../src/city/scene"
const r1 = (n: number) => Math.round(n * 10) / 10
for (const L of Object.values(LOTS)) console.log("lot", L.id.padEnd(8), L.role.padEnd(7), "x", r1(L.x), "y", r1(L.y), "w", r1(L.w), "door", L.front.map(r1).join(","))
for (const r of Object.values(ROADS)) console.log("road", r.id.padEnd(8), "<-", r.parent.padEnd(6), r.pts.map((p) => "(" + p.map(r1).join(",") + ")").join(" "))
for (const a of Object.values(ANNEXES)) console.log("annex", a.id, "dir", a.dir, "x", r1(a.x), "y", r1(a.y), "A", a.A.map(r1).join(","), "B", a.B.map(r1).join(","))
console.log("hall", r1(HALL.x), r1(HALL.y), "plaza", JSON.stringify(PLAZA), "board", JSON.stringify(BOARD), "trees", TREES.length, "lamps", LAMPS.length)
/* contrôles : routes deux à deux, route contre bâtiments */
type R = { x0: number; y0: number; x1: number; y1: number }
const seg = (a: number[], b: number[], m: number): R => ({ x0: Math.min(a[0], b[0]) - m, y0: Math.min(a[1], b[1]) - m, x1: Math.max(a[0], b[0]) + m, y1: Math.max(a[1], b[1]) + m })
const hit = (a: R, b: R) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
const roads = Object.values(ROADS), bad: string[] = []
for (let i = 0; i < roads.length; i++) for (let j = i + 1; j < roads.length; j++) {
  const A = roads[i], B = roads[j]
  for (let a = 1; a < A.pts.length; a++) for (let b = 1; b < B.pts.length; b++) if (hit(seg(A.pts[a - 1], A.pts[a], 0.4), seg(B.pts[b - 1], B.pts[b], 0.4))) bad.push(`roads ${A.id}/${B.id} touch`)
}
for (const r of roads) for (const L of Object.values(LOTS)) {
  if (L.id === r.id || L.id === r.parent) continue
  for (let a = 1; a < r.pts.length; a++) if (hit(seg(r.pts[a - 1], r.pts[a], 0.4), { x0: L.x, y0: L.y, x1: L.x + L.w, y1: L.y + L.d })) bad.push(`road ${r.id} crosses ${L.id}`)
}
/* routes contre jardins, habitants, annexes, ponts et halle (y compris ceux du parent : la route ne passe que sur sa parcelle) */
const rests: { id: string; r: R }[] = []
for (const L of Object.values(LOTS)) {
  if (L.bed) rests.push({ id: L.id + ":bed", r: { x0: L.bed.x, y0: L.bed.y, x1: L.bed.x + L.bed.w, y1: L.bed.y + L.bed.d } })
  rests.push({ id: L.id + ":yard", r: { x0: L.yard[0] - 0.3, y0: L.yard[1] - 0.3, x1: L.yard[0] + 0.3, y1: L.yard[1] + 0.3 } })
}
for (const a of Object.values(ANNEXES)) {
  rests.push({ id: a.id + ":annex", r: { x0: a.x, y0: a.y, x1: a.x + a.w, y1: a.y + a.d } })
  for (let i = 1; i < 10; i++) { const p = [a.A[0] + (a.B[0] - a.A[0]) * i / 10, a.A[1] + (a.B[1] - a.A[1]) * i / 10]; rests.push({ id: a.id + ":bridge", r: { x0: p[0] - 0.05, y0: p[1] - 0.05, x1: p[0] + 0.05, y1: p[1] + 0.05 } }) }
}
rests.push({ id: "hall", r: { x0: HALL.x, y0: HALL.y, x1: HALL.x + HALL.w, y1: HALL.y + HALL.d } })
for (const r of roads) for (const o of rests) {
  if (o.id.startsWith(r.id + ":")) continue
  for (let a = 1; a < r.pts.length; a++) if (hit(seg(r.pts[a - 1], r.pts[a], 0.4), o.r)) bad.push(`road ${r.id} over ${o.id}`)
}
console.log(bad.length ? [...new Set(bad)].join("\n") : "no road contact, no road through a building, garden, inhabitant, annex, bridge or halle")

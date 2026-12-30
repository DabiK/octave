// La carte de la mémoire d'un bot, posée sur le logo : un bras par sujet, un point allumé par souvenir. Et la poussière dont sort
// un bot qu'on crée. Rien ici ne connaît un souvenir : la page donne des points, leur bras et leur éclat.
import { logoCloud } from "./cloud.ts";
import { ease, smooth } from "./motion.ts";
import type { Box, Mark, Point } from "./motion.ts";
import { ARMS, BODY } from "./outline.ts";
import { particles } from "./particles.ts";
import type { Layer } from "./particles.ts";

/** Un souvenir. `weight` de 0 à 1 : sa taille. `asks` : il attend une décision. `dim` : hors de la recherche. `off` : éteint, prêt à s'allumer. */
export interface Light { id: string; arm: number; weight: number; asks?: boolean; dim?: boolean; off?: boolean }
interface Dot extends Light {
  point: Point; shine: number; x: number; y: number; goal: number;
  /** Trajet en cours : d'un endroit de la page vers sa place, ou de sa place vers un autre souvenir. */
  path?: { from?: { x: number; y: number }; into?: string; at: number; life: number };
  falling?: number;
}

export const ARM_COUNT = ARMS.length;
/** Bras, du plus grand au plus petit : le sujet le plus fourni prend le premier. */
export const ARMS_BY_SIZE = [3, 0, 5, 1, 4, 2, 6, 7];
const BODY_ZONE = ARM_COUNT, SPOTS = 64, SIDE = 560, SPAN = 1100;

let zones: { of: Uint8Array; spots: Point[][] } | undefined;
/** Le bras de chaque point du logo, et les places des souvenirs : au cœur du bras, chacune loin des précédentes. */
function anatomy() {
  if (zones) return zones;
  const cloud = logoCloud(), of = new Uint8Array(cloud.length).fill(BODY_ZONE), spots: Point[][] = ARMS.map(() => []);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIDE;
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  if (!pen) return zones = { of, spots };
  const scale = SIDE / SPAN, inside = (path: string) => {
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, SIDE, SIDE);
    pen.setTransform(scale, 0, 0, scale, -88 * scale, 34 * scale);
    pen.fill(new Path2D(path));
    const { data } = pen.getImageData(0, 0, SIDE, SIDE);
    return (x: number, y: number) => data[(Math.floor(y * SIDE) * SIDE + Math.floor(x * SIDE)) * 4 + 3]! > 127;
  };
  const body = inside(BODY);
  ARMS.forEach((path, arm) => {
    const holds = inside(path), own: Point[] = [], deep: Point[] = [];
    cloud.forEach((point, rank) => {
      const x = 0.5 + Math.cos(point.angle) * point.radius, y = 0.5 + Math.sin(point.angle) * point.radius;
      if (!holds(x, y) || body(x, y)) return;
      of[rank] = arm;
      own.push(point);
      if (holds(x + 0.012, y) && holds(x - 0.012, y) && holds(x, y + 0.012) && holds(x, y - 0.012)) deep.push(point);
    });
    const pool = (deep.length > 30 ? deep : own).slice(0, 260), far = pool.map(() => Infinity);
    for (let next = 0; pool.length && spots[arm]!.length < Math.min(SPOTS, pool.length);) {
      const chosen = pool[next]!, cx = Math.cos(chosen.angle) * chosen.radius, cy = Math.sin(chosen.angle) * chosen.radius;
      spots[arm]!.push(chosen);
      far[next] = -1;
      pool.forEach((point, i) => { if (far[i]! >= 0) far[i] = Math.min(far[i]!, (Math.cos(point.angle) * point.radius - cx) ** 2 + (Math.sin(point.angle) * point.radius - cy) ** 2); });
      next = far.indexOf(Math.max(...far));
    }
  });
  return zones = { of, spots };
}

function createMemoryMap() {
  const dots = new Map<string, Dot>(), lit = new Array<number>(ARM_COUNT + 1).fill(1);
  let rings: { id: string; at: number }[] = [], focus = -1, thread = 0, over: string | undefined, still = false;
  const settled: Mark = { x: 0, y: 0, opacity: 0 };
  const wake = () => particles.touch();
  const place = (arm: number): Point | undefined => {
    const spots = anatomy().spots[arm] ?? [], taken = new Set([...dots.values()].map(dot => dot.point));
    return spots.find(point => !taken.has(point)) ?? spots[dots.size % (spots.length || 1)];
  };

  const layer: Layer = {
    step(now, elapsed, reduced) {
      still = reduced;
      let moving = rings.length > 0;
      const near = (value: number, goal: number, settle: number) => {
        const next = still ? goal : ease(value, goal, elapsed, settle);
        if (next !== goal) moving = true;
        return next;
      };
      thread = near(thread, focus >= 0 ? 1 : 0, 260);
      for (let zone = 0; zone <= BODY_ZONE; zone++) lit[zone] = near(lit[zone]!, focus < 0 ? 1 : zone === focus ? 1.9 : zone === BODY_ZONE ? 0.45 : 0.32, 220);
      for (const dot of [...dots.values()]) {
        dot.shine = near(dot.shine, dot.goal, dot.falling ? 420 : 260);
        if (dot.path) moving = true;
        if (!dot.goal && !dot.shine) { dot.falling = undefined; if (!dot.off) dots.delete(dot.id); }
      }
      rings = rings.filter(ring => now - ring.at < 900 && dots.has(ring.id));
      return moving;
    },
    shade: rank => lit[anatomy().of[rank]!]!,
    paint(pen, locate, { ink, amber, landed, phase, now }) {
      for (const dot of dots.values()) {
        if (!dot.goal && !dot.shine) continue;
        locate(settled, dot.point);
        let { x, y } = settled;
        const { path } = dot;
        if (path) {
          const k = Math.min(1, Math.max(0, (now - path.at) / path.life)), e = smooth(k), other = path.into ? dots.get(path.into) : undefined;
          if (other) locate(settled, other.point);
          const start = path.from ?? { x, y }, end = other ? { x: settled.x, y: settled.y } : { x, y };
          const dx = end.x - start.x, dy = end.y - start.y, bend = Math.sin(Math.PI * e) * 0.22;
          x = start.x + dx * e - dy * bend;
          y = start.y + dy * e + dx * bend;
          if (k >= 1) {
            dot.path = undefined;
            if (path.into) { dot.goal = dot.shine = 0; dot.off = true; } else rings.push({ id: dot.id, at: now });
          }
        }
        if (dot.falling) { const k = (now - dot.falling) / 1300; y += 46 * k * k; x += 9 * k; }
        dot.x = x;
        dot.y = y;
      }
      // Le fil d'un sujet : les souvenirs d'un même bras, reliés du corps vers la pointe.
      if (thread > 0.02 && focus >= 0) {
        const own = [...dots.values()].filter(dot => dot.arm === focus && dot.shine > 0.4).sort((a, b) => a.point.radius - b.point.radius);
        pen.fillStyle = ink;
        pen.globalAlpha = 0.6 * thread * landed;
        for (let i = 1; i < own.length; i++) {
          const a = own[i - 1]!, b = own[i]!, steps = Math.max(1, Math.floor(Math.hypot(b.x - a.x, b.y - a.y) / 4));
          for (let j = 1; j < steps; j++) pen.fillRect(a.x + (b.x - a.x) * j / steps, a.y + (b.y - a.y) * j / steps, 1, 1);
        }
      }
      const disc = (x: number, y: number, radius: number) => { pen.beginPath(); pen.arc(x, y, radius, 0, 2 * Math.PI); };
      for (const dot of dots.values()) {
        if (dot.shine < 0.01) continue;
        const pointed = over === dot.id, tide = 0.8 + 0.2 * Math.sin(phase * 1.3 + dot.point.order * 30);
        const radius = (1.7 + dot.weight * 1.5) * (pointed ? 1.5 : 1), alpha = dot.shine * landed * (focus >= 0 && dot.arm !== focus ? 0.22 : dot.dim ? 0.3 : 1);
        pen.fillStyle = pen.strokeStyle = dot.asks ? amber : ink;
        for (const halo of [2, 3.3]) { pen.globalAlpha = alpha * 0.09 * tide; disc(dot.x, dot.y, radius * halo); pen.fill(); }
        pen.globalAlpha = alpha * (pointed ? 1 : tide);
        disc(dot.x, dot.y, radius);
        pen.fill();
        if (pointed) { pen.lineWidth = 1; pen.globalAlpha = 0.7 * landed; disc(dot.x, dot.y, radius + 5); pen.stroke(); }
      }
      for (const ring of rings) {
        const dot = dots.get(ring.id), k = Math.max(0, now - ring.at) / 900, reach = 4 + 30 * smooth(Math.min(1, k));
        if (!dot) continue;
        pen.fillStyle = dot.asks ? amber : ink;
        pen.globalAlpha = 0.8 * Math.max(0, 1 - k) * landed;
        for (let i = 0; i < 34; i++) pen.fillRect(dot.x + Math.cos(i / 34 * 2 * Math.PI) * reach, dot.y + Math.sin(i / 34 * 2 * Math.PI) * reach, 1.1, 1.1);
      }
    },
  };

  return {
    layer,
    /** Les souvenirs à montrer. Un point nouveau s'allume sur place, un point absent s'éteint, les autres gardent la leur. */
    show(lights: Light[]): void {
      const kept = new Set(lights.map(light => light.id));
      for (const light of lights) {
        const known = dots.get(light.id), next = { asks: false, dim: false, off: false, ...light, goal: light.off ? 0 : 1, falling: undefined };
        if (known && known.arm === light.arm) { Object.assign(known, next); continue; }
        const point = place(light.arm);
        if (point) dots.set(light.id, { ...next, point, shine: known?.shine ?? 0, x: -100, y: -100 });
      }
      for (const dot of dots.values()) if (!kept.has(dot.id)) { dot.goal = 0; dot.off = false; }
      wake();
    },
    /** Éclaire un bras et relie ses souvenirs. Sans bras, tous reviennent. */
    focus(arm = -1): void { if (focus !== arm) { focus = arm; wake(); } },
    hover(id?: string): void { if (over !== id) { over = id; wake(); } },
    /** Le souvenir sous ce point de la page. */
    near(x: number, y: number): string | undefined {
      let found: string | undefined, reach = 17;
      for (const dot of dots.values()) {
        if (dot.shine < 0.5 || (focus >= 0 && dot.arm !== focus)) continue;
        const away = Math.hypot(dot.x - x, dot.y - y);
        if (away < reach) { reach = away; found = dot.id; }
      }
      return found;
    },
    at(id: string): { x: number; y: number } | undefined { const dot = dots.get(id); return dot && dot.x >= 0 ? { x: dot.x, y: dot.y } : undefined; },
    /** Un souvenir arrive depuis un endroit de la page, le corps de la pieuvre par défaut. */
    fly(id: string, from?: Box): void {
      const dot = dots.get(id);
      if (!dot) return;
      dot.goal = 1;
      if (!still) { dot.shine = 1; dot.path = { from: from ? { x: from.x + from.width / 2, y: from.y + from.height / 2 } : particles.center(), at: performance.now(), life: 1100 }; }
      wake();
    },
    /** Il rejoint un autre souvenir et disparaît dedans. */
    join(id: string, into: string): void {
      const dot = dots.get(id);
      if (!dot) return;
      if (still) dot.goal = 0; else dot.path = { into, at: performance.now(), life: 950 };
      dot.off = true;
      wake();
    },
    fall(id: string): void { const dot = dots.get(id); if (dot) { dot.goal = 0; dot.falling = performance.now(); wake(); } },
    light(id: string, on: boolean): void { const dot = dots.get(id); if (dot) { dot.goal = on ? 1 : 0; dot.off = !on; dot.falling = undefined; wake(); } },
    ring(id: string): void { if (!still && dots.has(id)) { rings.push({ id, at: performance.now() }); wake(); } },
  };
}
export const memoryMap = createMemoryMap();

/** Avant sa création, un bot n'est que poussière : les points se rassemblent à mesure qu'on le décrit. */
function createDust() {
  let gathered = 0, goal = 0;
  const layer: Layer = {
    step(_now, elapsed, still) { gathered = still ? goal : ease(gathered, goal, elapsed, 520); return gathered !== goal; },
    bend(mark, point) {
      if (gathered >= 1) return;
      const spread = (1 - gathered) ** 1.4, angle = point.order * 44 + point.angle;
      mark.x += Math.cos(angle) * spread * (0.12 + point.glow * 0.6);
      mark.y += Math.sin(angle) * spread * (0.12 + point.glow * 0.5);
    },
    shade: () => 0.55 + 0.45 * Math.min(1, gathered + 0.2),
  };
  return {
    layer,
    /** De 0, dispersée, à 1, entière. */
    gather(share: number): void { goal = share; particles.touch(); },
    scatter(share: number): void { gathered = goal = share; particles.touch(); },
  };
}
export const dust = createDust();

// Mouvement des particules, sans navigateur : où se trouve chaque point à un instant donné.
// Le logo nage au repos, ralentit pendant un tour, s'écarte sous la souris et se défait pour se refaire ailleurs quand on change de vue.

/** Point du logo : son angle et sa distance depuis l'œil, puis deux tirages fixes (ordre de départ, éclat). */
export interface Point { angle: number; radius: number; order: number; glow: number }
/** Place du logo dans la page : centre, côté et opacité. */
export interface Place { x: number; y: number; size: number; opacity: number; share: number }

/** « hero » : logo au centre d'une page vide. « back » : logo en fond, derrière du texte. « map » : carte de la mémoire d'un bot. */
export type Role = "hero" | "back" | "map";
/** Opacité, part des points dessinés, ampleur et allure de la nage. Derrière du texte, tout baisse. */
export const ROLES: Record<Role, { opacity: number; share: number; sway: number; rate: number }> = {
  hero: { opacity: 0.9, share: 1, sway: 0.085, rate: 1 },
  back: { opacity: 0.17, share: 0.7, sway: 0.06, rate: 0.7 },
  map: { opacity: 0.5, share: 1, sway: 0.05, rate: 0.85 },
};
/** Pendant un tour, le logo de fond pâlit encore : l'œil reste sur la réponse. */
export const HUSH = 0.62;
/** Pendant un tour, part de l'allure qui reste : une dérive qu'on devine, jamais un grand motif qui s'agite derrière le texte qu'on lit. */
export const LULL = 0.4;

export const FLIGHT = 1050;
export const RIPPLE = 1300;

/** Allure visée de la nage. Un tour en cours la ralentit ; une fenêtre délaissée ou un système réglé en mouvement réduit l'arrêtent. */
export function pace(role: Role, { busy, asleep, reduced }: { busy: boolean; asleep: boolean; reduced: boolean }): number {
  return asleep || reduced ? 0 : ROLES[role].rate * (busy ? LULL : 1);
}

/** Rapproche `value` de `goal` sans à-coup, puis s'y pose exactement : une allure nulle arrête le dessin. */
export function ease(value: number, goal: number, elapsed: number, settle = 380): number {
  const next = goal + (value - goal) * Math.exp(-elapsed / settle);
  return Math.abs(next - goal) < 0.004 ? goal : next;
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
export const smooth = (k: number) => k < 0.5 ? 4 * k * k * k : 1 - 4 * (1 - k) ** 3;

/** Tirage fixe entre 0 et 1 : le logo a les mêmes points à chaque ouverture. */
export const dice = (seed: number) => { const value = Math.sin(seed * 127.1 + 11.7) * 43758.5453; return value - Math.floor(value); };

/** Sème `count` points dans une forme donnée sur le carré unité, gardés autour de son centre. */
export function sow(count: number, inside: (x: number, y: number) => boolean): Point[] {
  const points: Point[] = [];
  for (let seed = 1; points.length < count && seed < count * 40; seed++) {
    const x = dice(seed), y = dice(seed + 0.37);
    if (inside(x, y)) points.push({ angle: Math.atan2(y - 0.5, x - 0.5), radius: Math.hypot(x - 0.5, y - 0.5), order: dice(seed + 0.71), glow: dice(seed + 0.13) });
  }
  return points;
}

/** Position d'un point, réécrite à chaque appel : des milliers de points par image ne doivent rien allouer. */
export interface Mark { x: number; y: number; opacity: number }

/** Les bras nagent : plus un point est loin de l'œil, plus il s'écarte. `phase` avance avec l'allure. */
export function swim(mark: Mark, point: Point, phase: number, sway: number): void {
  const reach = clamp((point.radius - 0.1) / 0.36);
  const angle = point.angle + sway * reach * Math.sin(phase * 1.15 - point.radius * 9) + sway * 0.3 * Math.sin(phase * 0.4);
  const radius = point.radius * (1 + sway * 0.16 * Math.sin(phase * 0.8 + point.angle * 2));
  mark.x = Math.cos(angle) * radius;
  mark.y = Math.sin(angle) * radius;
}

/**
 * Le petit logo d'attente : à 24 pixels, la nage du fond ne se verrait pas. Les bras ondulent plus large et plus vite, et une lueur
 * en fait le tour toutes les deux secondes et demie.
 */
export function stir(mark: Mark, point: Point, time: number): void {
  swim(mark, point, time * 2.4, 0.3);
  mark.opacity = 0.24 + 0.76 * (0.5 + 0.5 * Math.cos(point.angle - time * 2.5)) ** 2;
}

/**
 * Trajet du logo entre deux places, `progress` allant de 0 à 1. En vol, chaque point part à son heure, se disperse et se repose.
 * `calm` : rien ne traverse la page. Les points s'éteignent sur place et se rallument à l'arrivée.
 */
export function travel(mark: Mark, point: Point, rank: number, from: Place, to: Place, progress: number, calm: boolean): void {
  const k = clamp((progress - point.order * 0.38) / 0.62), shine = 0.45 + 0.55 * point.glow;
  const before = rank < from.share ? from.opacity : 0, after = rank < to.share ? to.opacity : 0;
  if (calm) {
    const place = k < 0.5 ? from : to;
    mark.x = place.x + mark.x * place.size;
    mark.y = place.y + mark.y * place.size;
    mark.opacity = shine * (k < 0.5 ? before * (1 - 2 * k) : after * (2 * k - 1));
    return;
  }
  const e = smooth(k), fly = 4 * k * (1 - k), { x, y } = mark;
  mark.x = from.x + x * from.size + (to.x + x * to.size - from.x - x * from.size) * e + fly * 46 * Math.sin(point.angle * 3 + point.glow * 5);
  mark.y = from.y + y * from.size + (to.y + y * to.size - from.y - y * from.size) * e + fly * 46 * Math.cos(point.radius * 14 + point.glow * 5);
  mark.opacity = shine * (before + (after - before) * e + fly * 0.12);
}

/** Place d'un logo parti de `from` vers `to` et interrompu en route : le trajet suivant en repart. `calm` : il s'éteignait, sans voler. */
export function midway(from: Place, to: Place, progress: number, calm: boolean): Place {
  if (calm) {
    // L'éclat moyen de points partis chacun à son heure : le logo ne se rallume pas d'un coup.
    const place = progress < 0.5 ? from : to, parts = 9;
    let light = 0;
    for (let i = 0; i < parts; i++) light += Math.abs(1 - 2 * clamp((progress - 0.38 * i / (parts - 1)) / 0.62)) / parts;
    return { ...place, opacity: place.opacity * light };
  }
  const e = smooth(clamp(progress)), mix = (a: number, b: number) => a + (b - a) * e;
  return { x: mix(from.x, to.x), y: mix(from.y, to.y), size: mix(from.size, to.size), opacity: mix(from.opacity, to.opacity), share: e < 0.5 ? from.share : to.share };
}

/** Écart que la souris donne aux points du logo, en pixels. */
export const PART = 20;
/** Le logo s'écarte autour du pointeur, de `strength` pixels au plus. */
export function part(mark: Mark, x: number, y: number, strength: number): void {
  const dx = mark.x - x, dy = mark.y - y, square = dx * dx + dy * dy, push = strength * Math.exp(-square / 7200) / (Math.sqrt(square) + 6);
  mark.x += dx * push;
  mark.y += dy * push;
}

/** Une onde part d'un clic et déplace à peine les points sur son passage. */
export function ripple(mark: Mark, x: number, y: number, age: number): void {
  const k = age / RIPPLE;
  if (k < 0 || k > 1) return;
  const dx = mark.x - x, dy = mark.y - y, distance = Math.hypot(dx, dy) || 1;
  const push = 5 * (1 - k) * Math.exp(-(((distance - k * 520) / 46) ** 2)) / distance;
  mark.x += dx * push;
  mark.y += dy * push;
}

export interface Box { x: number; y: number; width: number; height: number }
/** Grain lâché par l'interface : il s'écarte d'un clic (« loose ») ou va d'un endroit à un autre (« bound »). */
export interface Grain { x: number; y: number; dx: number; dy: number; bend: number; bound: boolean; size: number; opacity: number; at: number; life: number }

type Random = () => number;

/** Un clic : quelques grains à peine visibles, qui s'effacent avant qu'on les cherche. Un signe, pas une explosion. */
export const CLICK = { count: 7, reach: 13, opacity: 0.38, life: 420 };
export function burst(x: number, y: number, now: number, random: Random = Math.random): Grain[] {
  return Array.from({ length: CLICK.count }, (_, i) => {
    const angle = (i + random() * 0.8) / CLICK.count * 2 * Math.PI, reach = CLICK.reach * (0.55 + random() * 0.45);
    return { x, y, dx: Math.cos(angle) * reach, dy: Math.sin(angle) * reach, bend: 0, bound: false, size: 0.8,
      opacity: CLICK.opacity * (0.7 + random() * 0.3), at: now, life: CLICK.life * (0.7 + random() * 0.3) };
  });
}

/** Un grain qui se lève de la zone de saisie à la frappe. */
export function lift(box: Box, now: number, random: Random = Math.random): Grain {
  return { x: box.x + random() * box.width, y: box.y, dx: (random() - 0.5) * 14, dy: -10 - random() * 10, bend: 0, bound: false, size: 0.8, opacity: 0.35, at: now, life: 620 };
}

const rim = (box: Box, random: Random): [number, number] => {
  let u = random() * 2 * (box.width + box.height);
  if (u < box.width) return [box.x + u, box.y];
  if ((u -= box.width) < box.height) return [box.x + box.width, box.y + u];
  if ((u -= box.height) < box.width) return [box.x + u, box.y + box.height];
  return [box.x, box.y + u - box.width];
};

/** Des grains quittent `from` et vont dessiner le contour de `to`. */
export function carry(from: Box, to: Box, count: number, now: number, random: Random = Math.random): Grain[] {
  return Array.from({ length: count }, () => {
    const x = from.x + random() * from.width, y = from.y + random() * from.height, [ex, ey] = rim(to, random);
    return { x, y, dx: ex - x, dy: ey - y, bend: (random() - 0.5) * 60, bound: true, size: 1, opacity: 0.55, at: now + random() * 130, life: 420 + random() * 280 };
  });
}

/** Un front de grains traverse une vue qui vient de changer. */
export function sweep(box: Box, now: number, random: Random = Math.random): Grain[] {
  const count = Math.round(Math.min(90, box.width * box.height / 4600));
  return Array.from({ length: count }, () => {
    const u = random();
    return { x: box.x + u * box.width - 30, y: box.y + random() * box.height, dx: 56, dy: 0, bend: 0, bound: true, size: 1, opacity: 0.3, at: now + u * 260, life: 420 };
  });
}

/** Position d'un grain à l'instant `now`. Faux avant son départ et après sa fin. */
export function drift(mark: Mark, grain: Grain, now: number): boolean {
  const k = (now - grain.at) / grain.life;
  if (k < 0 || k >= 1) return false;
  if (!grain.bound) {
    const e = 1 - (1 - k) ** 3;
    mark.x = grain.x + grain.dx * e;
    mark.y = grain.y + grain.dy * e;
    mark.opacity = grain.opacity * (1 - k) ** 2;
    return true;
  }
  const e = smooth(k), length = Math.hypot(grain.dx, grain.dy) || 1, side = Math.sin(Math.PI * e) * grain.bend;
  mark.x = grain.x + grain.dx * e - grain.dy / length * side;
  mark.y = grain.y + grain.dy * e + grain.dx / length * side;
  mark.opacity = grain.opacity * Math.sin(Math.PI * Math.min(1, k * 0.92 + 0.08));
  return true;
}

/** Largeur, en pixels, de la rangée de points d'une variable : un point par élément, puis une échelle qui se tasse jusqu'au million. */
export function pileWidth(count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const dots = count <= 8 ? Math.ceil(count) : Math.min(20, Math.round(8 + 12 * Math.log(count / 8) / Math.log(125_000)));
  return dots * 4;
}

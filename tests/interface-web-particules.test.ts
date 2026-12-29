import assert from "node:assert/strict";
import test from "node:test";
import { CLICK, FLIGHT, HUSH, LULL, PART, ROLES, burst, carry, drift, ease, midway, pace, part, pileWidth, sow, stir, sweep, swim, travel } from "../gui/src/particles/motion.ts";
import type { Grain, Mark, Place, Role } from "../gui/src/particles/motion.ts";

const calm = { busy: false, asleep: false, reduced: false };
const roles = Object.keys(ROLES) as Role[];
const middle = () => 0.5;
const points = sow(400, (x, y) => Math.hypot(x - 0.5, y - 0.5) < 0.45);

/** Écart le plus grand d'un grain à son départ, sur toute sa vie. */
function reach(grain: Grain): number {
  const mark: Mark = { x: 0, y: 0, opacity: 0 };
  let far = 0;
  for (let now = grain.at; now < grain.at + grain.life; now += 5) if (drift(mark, grain, now)) far = Math.max(far, Math.hypot(mark.x - grain.x, mark.y - grain.y));
  return far;
}

test("le logo nage au repos, ralentit pendant un tour et s'arrête fenêtre délaissée ou mouvement réduit", () => {
  for (const role of roles) {
    assert.ok(pace(role, calm) > 0, role);
    const busy = pace(role, { ...calm, busy: true });
    assert.ok(busy > 0 && busy <= pace(role, calm) / 2, `${role}, pendant un tour`);
    for (const reason of ["asleep", "reduced"] as const) assert.equal(pace(role, { ...calm, busy: true, [reason]: true }), 0, `${role}, ${reason}`);
  }
  // Derrière du texte, il est plus pâle, plus lent et moins dense qu'au centre d'une page vide, et pâlit encore pendant un tour.
  for (const trait of ["opacity", "share", "sway", "rate"] as const) assert.ok(ROLES.back[trait] < ROLES.hero[trait], trait);
  assert.ok(ROLES.back.opacity <= 0.2 && HUSH < 1 && LULL <= 0.5);
});

test("les points s'écartent de la souris sans aller loin, et ceux qui en sont loin ne bougent pas", () => {
  const push = (distance: number) => { const mark: Mark = { x: 100 + distance, y: 100, opacity: 1 }; part(mark, 100, 100, PART); return mark.x - 100 - distance; };
  for (const distance of [1, 10, 30, 60, 120]) assert.ok(push(distance) > 0 && push(distance) <= PART, `à ${distance} pixels`);
  assert.ok(push(20) > 12);
  assert.ok(push(300) < 0.01);
});

test("le petit logo d'attente ondule plus large que celui du fond et une lueur en fait le tour", () => {
  const mark: Mark = { x: 0, y: 0, opacity: 0 }, still: Mark = { ...mark };
  /** Plus grand écart d'un point en une demi-seconde, en pixels d'un logo de 24 pixels. */
  const slide = (move: (mark: Mark, time: number, index: number) => void) => Math.max(...points.map((_, i) => { move(mark, 1, i); move(still, 1.5, i); return 24 * Math.hypot(mark.x - still.x, mark.y - still.y); }));
  assert.ok(slide((mark, time, i) => stir(mark, points[i]!, time)) > 1.5);
  assert.ok(slide((mark, time, i) => swim(mark, points[i]!, time, ROLES.back.sway)) < 1);
  for (const point of points.slice(0, 40)) {
    const light = Array.from({ length: 26 }, (_, i) => { stir(mark, point, i / 10); return mark.opacity; });
    assert.ok(Math.max(...light) > 0.9 && Math.min(...light) < 0.35 && Math.min(...light) > 0.2);
  }
});

test("l'allure tombe exactement à zéro en moins de trois secondes, sans à-coup", () => {
  let rate = pace("back", calm), spent = 0;
  while (rate > 0) {
    const next = ease(rate, 0, 38);
    assert.ok(next < rate && rate - next < 0.1, "ralentit par petits pas");
    rate = next;
    spent += 38;
    assert.ok(spent < 3000, "s'arrête");
  }
  assert.equal(rate, 0);
});

test("pendant un tour, le logo change de vue sans rien faire traverser à l'écran", () => {
  const from: Place = { x: 200, y: 300, size: 200, opacity: 0.2, share: 1 }, to: Place = { ...from, x: 1200 };
  const mark: Mark = { x: 0, y: 0, opacity: 0 };
  const between = (quiet: boolean) => {
    let count = 0;
    for (let progress = 0; progress <= 1; progress += 0.05) for (const [rank, point] of points.entries()) {
      swim(mark, point, 1, 0.06);
      travel(mark, point, rank / points.length, from, to, progress, quiet);
      if (mark.opacity > 0 && mark.x > 400 && mark.x < 1000) count++;
    }
    return count;
  };
  assert.equal(between(true), 0);
  // Hors d'un tour, les points volent d'une vue à l'autre.
  assert.ok(between(false) > 0);
  assert.ok(FLIGHT <= 1200);
});

test("un logo interrompu pendant qu'il s'éteint repart de l'éclat qu'il avait, là où il était", () => {
  const from: Place = { x: 200, y: 300, size: 200, opacity: 0.2, share: 1 }, to: Place = { ...from, x: 1200 };
  const mark: Mark = { x: 0, y: 0, opacity: 0 };
  for (let progress = 0; progress <= 1.2; progress += 0.05) {
    const again = midway(from, to, progress, true);
    assert.ok(again.x === from.x || again.x === to.x, "jamais entre les deux vues");
    let light = 0;
    for (const [rank, point] of points.entries()) { swim(mark, point, 1, 0.06); travel(mark, point, rank / points.length, from, to, progress, true); light += mark.opacity / (0.45 + 0.55 * point.glow) / points.length; }
    assert.ok(Math.abs(again.opacity - light) < 0.01, `à ${progress.toFixed(2)}, ${again.opacity} au lieu de ${light}`);
  }
  for (const [progress, place] of [[0, from], [1, to]] as const) assert.ok(Math.abs(midway(from, to, progress, true).opacity - place.opacity) < 1e-9);
});

test("un clic ne lâche que quelques grains pâles, courts et proches", () => {
  const grains = burst(100, 100, 0);
  assert.equal(grains.length, CLICK.count);
  assert.ok(CLICK.count <= 8 && CLICK.reach <= 14 && CLICK.life <= 450 && CLICK.opacity <= 0.4);
  for (const grain of grains) {
    assert.ok(reach(grain) <= CLICK.reach);
    assert.ok(grain.opacity <= CLICK.opacity && grain.life <= CLICK.life && grain.size <= 1);
  }
});

test("les grains d'un envoi rejoignent la bulle et ceux d'un changement de vue restent peu nombreux", () => {
  const from = { x: 10, y: 10, width: 20, height: 20 }, bubble = { x: 300, y: 200, width: 100, height: 40 };
  const mark: Mark = { x: 0, y: 0, opacity: 0 };
  for (const grain of carry(from, bubble, 30, 0)) {
    drift(mark, grain, grain.at + grain.life - 0.01);
    assert.ok(mark.x > 298 && mark.x < 402 && mark.y > 198 && mark.y < 242, `${mark.x}, ${mark.y}`);
    assert.equal(drift(mark, grain, grain.at + grain.life + 1), false);
  }
  assert.ok(sweep({ x: 0, y: 0, width: 4000, height: 3000 }, 0, middle).length <= 90);
  assert.equal(sweep({ x: 0, y: 0, width: 10, height: 10 }, 0, middle).length, 0);
});

test("la taille d'une variable s'écrit en points, un par élément puis de plus en plus serrés", () => {
  assert.equal(pileWidth(0), 0);
  assert.equal(pileWidth(Number.NaN), 0);
  assert.equal(pileWidth(3), 12);
  assert.ok(pileWidth(40) < pileWidth(18_402) && pileWidth(18_402) < pileWidth(900_000));
  assert.equal(pileWidth(10 ** 12), pileWidth(1_000_000));
});

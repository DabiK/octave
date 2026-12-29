// Dessin des particules sur deux canvas fixes : le logo derrière la page, les grains au-dessus. Rien ici ne reçoit de clic,
// ne lit le contenu d'une session ni ne décide de quoi que ce soit : la page est la même sans particules.
import { logoCloud } from "./cloud.ts";
import { FLIGHT, HUSH, PART, RIPPLE, ROLES, burst, carry, dice, drift, ease, lift, midway, pace, part, ripple, stir, sweep, swim, travel } from "./motion.ts";
import type { Box, Grain, Mark, Place, Point, Role } from "./motion.ts";

/** Ce qu'une vue ajoute au logo qu'elle porte : la carte de la mémoire d'un bot, ou la poussière dont il sort. */
export interface Layer {
  /** Avance ses mouvements. Vrai tant qu'il en reste. */
  step(now: number, elapsed: number, still: boolean): boolean;
  /** Déplace un point du logo, avant son trajet vers la page. */
  bend?(mark: Mark, point: Point): void;
  /** Éclat du point de rang `rank` ; 1 le laisse tel quel. */
  shade(rank: number): number;
  /** Dessine par-dessus, en pixels de la page. `locate` : où se trouve un point du logo. `landed` : de 0 en vol à 1 une fois posé. */
  paint?(pen: CanvasRenderingContext2D, locate: (mark: Mark, point: Point) => void, look: { ink: string; amber: string; landed: number; phase: number; now: number }): void;
}

/**
 * Emplacement du logo, déclaré par une vue. `id` : ce qu'elle montre ; en changer défait puis refait le logo. `busy` : un tour court.
 * `plain` : une vue sobre, comme les réglages ; le logo y vient et en part en s'éteignant, et aucun grain n'y mène.
 * `frame` : la zone qui défile autour de lui ; posé, il n'en déborde pas.
 */
export interface Berth { element: HTMLElement; role: Role; id: string; busy: boolean; plain: boolean; layer?: Layer; frame?: Element }
export type Speck = "orb" | "stream" | "logo";

const NOWHERE: Place = { x: 0, y: 0, size: 0, opacity: 0, share: 1 };
/** Sans geste pendant ce temps, le logo s'arrête : une fenêtre laissée ouverte ne consomme rien. */
const ASLEEP = 40_000;
/** Images par seconde quand rien ne vole : la nage est lente, davantage ne se verrait pas. */
const QUIET = 1000 / 26;
const ACTS = 'button, a[href], select, summary, label, input, textarea, [role="option"], [role="tab"], [role="menuitem"]';
const CHOSEN = '[aria-current="page"], [role="tab"][aria-selected="true"]';

const boxOf = (element: Element): Box => { const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height }; };

function createParticles() {
  let sky: HTMLCanvasElement | undefined, air: HTMLCanvasElement | undefined;
  let reduced: MediaQueryList | undefined, forced: MediaQueryList | undefined;
  let ink = "#ededea", amber = "#efb06c", adding = false, frame = 0, last = 0, moved = 0;
  // Le logo : sa place d'avant, la sienne, le départ du vol en cours.
  let from = NOWHERE, to = NOWHERE, since = -FLIGHT, shown: Berth | undefined, calm = false, stale = true;
  let phase = 2.2, rate = 0, dim = 1, sway = ROLES.hero.sway, touched = 0;
  const berths = new Set<Berth>(), specks = new Map<HTMLCanvasElement, { kind: Speck; seen: boolean; ink: string }>();
  let sent: { from: Box; at: number } | undefined;
  let waves: { x: number; y: number; at: number }[] = [], grains: Grain[] = [];
  const mouse = { x: 0, y: 0, toX: 0, toY: 0, on: 0, goal: 0 }, mark: Mark = { x: 0, y: 0, opacity: 0 };

  const still = () => reduced?.matches === true;
  const off = () => !sky || forced?.matches === true;
  const asleep = (now: number) => now - touched > ASLEEP;
  const goal = (now: number) => shown ? pace(shown.role, { busy: shown.busy, asleep: asleep(now), reduced: still() }) : 0;
  const hush = () => shown?.busy ? HUSH : 1;
  const density = () => Math.min(2, devicePixelRatio || 1);

  function fit(canvas: HTMLCanvasElement) {
    const width = Math.round(canvas.clientWidth * density()), height = Math.round(canvas.clientHeight * density());
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const pen = width && height ? canvas.getContext("2d") : undefined;
    pen?.clearRect(0, 0, width, height);
    return pen ? { pen, width, height } : undefined;
  }

  /** La dernière vue montée et visible porte le logo. Une carte le garde devant une conversation qui revient derrière elle. */
  function berth(): Berth | undefined {
    let found: Berth | undefined;
    for (const candidate of berths) if (candidate.element.offsetWidth && candidate.element.offsetHeight && (found?.role !== "map" || candidate.role === "map")) found = candidate;
    return found;
  }

  function place(at: Berth | undefined): Place {
    if (!at) return { ...to, opacity: 0 };
    // `--fade` : la feuille de style pâlit un emplacement là où il passe sous du texte.
    // Un logo de fond ne défile pas avec le texte : il se mesure sur le cadre de la vue, pas sur son contenu.
    if (at.role === "map") { const { x, y, width, height } = boxOf(at.element); return { x: x + width / 2, y: y + height / 2, size: width, opacity: ROLES.map.opacity, share: 1 }; }
    const box = boxOf(at.role === "back" ? at.element.offsetParent ?? at.element : at.element), { opacity: full, share } = ROLES[at.role], opacity = full * Number(getComputedStyle(at.element).getPropertyValue("--fade") || 1);
    return { x: box.x + box.width / 2, y: box.y + box.height * (at.role === "hero" ? 0.5 : 0.48), size: Math.min(box.width * 0.98, box.height * (at.role === "hero" ? 1 : 0.86)), opacity, share };
  }

  /** Une vue a changé de place, de taille ou de contenu : le logo la rejoint. `attached` : elle défile, il reste collé à elle. */
  function settle(attached = false) {
    if (!sky) return;
    const now = performance.now(), next = berth(), target = place(next);
    const other = next?.id !== shown?.id || next?.role !== shown?.role;
    const apart = Math.abs(target.x - to.x) + Math.abs(target.y - to.y) + Math.abs(target.size - to.size) + 100 * Math.abs(target.opacity - to.opacity);
    if (!other && apart < 2) { shown = next && { ...next }; stale = true; wake(); return; }
    // Une page qui défile, une bordure qu'on tire, une ligne de plus dans la saisie : le logo suit, sans s'envoler à chaque pixel.
    const follows = !other && (attached || apart < 60 || now - moved < 160);
    moved = now;
    if (still()) { from = to = target; since = -FLIGHT; }
    else if (follows) to = target;
    else {
      from = to.opacity ? midway(from, to, (now - since) / FLIGHT, calm) : { ...target, opacity: 0 };
      to = target;
      since = now;
      // Pendant un tour ou autour d'une vue sobre, rien de grand ne traverse la page.
      calm = [next, shown].some(view => view?.busy || view?.plain);
    }
    shown = next && { ...next };
    stale = true;
    wake();
  }

  function paintLogo(now: number, elapsed: number) {
    rate = still() ? 0 : ease(rate, goal(now), elapsed);
    dim = still() ? hush() : ease(dim, hush(), elapsed);
    sway = ease(sway, ROLES[shown?.role ?? "back"].sway, elapsed);
    phase += rate * elapsed / 1000;
    // La souris n'écarte les points que tant que le logo nage : posée sur une page délaissée, elle ne la fait plus redessiner.
    // L'écart la suit avec un peu de retard au lieu d'être collé à elle.
    mouse.x = mouse.on > 0 ? ease(mouse.x, mouse.toX, elapsed, 110) : mouse.toX;
    mouse.y = mouse.on > 0 ? ease(mouse.y, mouse.toY, elapsed, 110) : mouse.toY;
    mouse.on = ease(mouse.on, goal(now) ? mouse.goal : 0, elapsed, 180);
    waves = waves.filter(wave => now - wave.at < RIPPLE);
    const surface = fit(sky!), progress = (now - since) / FLIGHT;
    const layer = shown?.layer;
    adding = layer?.step(now, elapsed, still()) ?? false;
    if (!surface || (!to.opacity && progress >= 1)) return;
    const { pen } = surface, scale = density(), cloud = logoCloud(), frame = progress >= 1 && shown?.frame ? boxOf(shown.frame) : undefined;
    pen.save();
    if (frame) { pen.beginPath(); pen.rect(frame.x * scale, frame.y * scale, frame.width * scale, frame.height * scale); pen.clip(); }
    pen.fillStyle = ink;
    for (let i = 0; i < cloud.length; i++) {
      const point = cloud[i]!, rank = i / cloud.length;
      if (rank >= from.share && rank >= to.share) break;
      swim(mark, point, phase, sway);
      layer?.bend?.(mark, point);
      travel(mark, point, rank, from, to, progress, calm);
      if (mark.opacity <= 0.003) continue;
      if (mouse.on > 0) part(mark, mouse.x, mouse.y, PART * mouse.on);
      for (const wave of waves) ripple(mark, wave.x, wave.y, now - wave.at);
      pen.globalAlpha = Math.min(1, mark.opacity * dim * (layer?.shade(i) ?? 1) * (1 + 0.3 * Math.sin(phase * 1.6 + point.order * 40)));
      const size = (point.glow > 0.93 ? 1.3 : 0.95) * scale;
      pen.fillRect(mark.x * scale, mark.y * scale, size, size);
    }
    if (layer?.paint) {
      pen.scale(scale, scale);
      layer.paint(pen, (at, point) => { swim(at, point, phase, sway); travel(at, point, 0, from, to, progress, calm); },
        { ink, amber, landed: Math.min(1, Math.max(0, (progress - 0.55) / 0.45)), phase, now });
    }
    pen.restore();
    pen.globalAlpha = 1;
  }

  function paintGrains(now: number) {
    if (!grains.length && air!.hidden) return;
    grains = grains.filter(grain => now < grain.at + grain.life);
    // Hors d'un effet, le canvas du dessus quitte la page : rien à composer au-dessus du texte.
    air!.hidden = !grains.length;
    if (!grains.length) return;
    const surface = fit(air!), scale = density();
    if (!surface) return;
    const { pen } = surface;
    pen.fillStyle = ink;
    for (const grain of grains) {
      if (!drift(mark, grain, now)) continue;
      pen.globalAlpha = mark.opacity;
      const size = grain.size * scale;
      pen.fillRect(mark.x * scale - size / 2, mark.y * scale - size / 2, size, size);
    }
    pen.globalAlpha = 1;
  }

  function paintSpeck(canvas: HTMLCanvasElement, { kind, ink }: { kind: Speck; ink: string }, now: number) {
    const surface = fit(canvas);
    if (!surface) return;
    const { pen, width, height } = surface, scale = density(), time = still() ? 1 : now / 1000;
    pen.fillStyle = ink;
    if (kind === "orb") {
      // Une bille de points qui tourne : la session travaille.
      const radius = width * 0.45, size = Math.max(scale * 0.75, width / 14);
      for (let i = 0; i < 74; i++) {
        const y = 1 - 2 * (i + 0.5) / 74, ring = Math.sqrt(1 - y * y), angle = i * 2.39996 + time * 0.9;
        pen.globalAlpha = 0.38 + 0.62 * Math.min(1, Math.max(0, Math.sin(angle) * 0.8 - y * 0.35 + 0.15));
        pen.fillRect(width / 2 + Math.cos(angle) * ring * radius - size / 2, height / 2 + y * radius - size / 2, size, size);
      }
    } else if (kind === "stream") {
      // Le filet pointillé de la cellule en cours, où passent quelques points.
      for (let i = 0; i < 22; i++) {
        const u = (dice(i) + time * (0.03 + 0.04 * dice(i + 50))) % 1;
        pen.globalAlpha = Math.sin(Math.PI * u) * (0.3 + 0.5 * dice(i + 9));
        pen.fillRect(u * width, height / 2 - 0.6 * scale, 1.2 * scale, 1.2 * scale);
      }
    } else {
      const cloud = logoCloud(), count = Math.min(cloud.length, Math.floor(width * height * 0.3));
      for (let i = 0; i < count; i++) {
        const point = cloud[i]!;
        // Sans mouvement, la lueur s'arrêterait sur un seul bras : le logo est éclairé en entier et garde sa forme.
        if (still()) { swim(mark, point, 0, 0); mark.opacity = 0.4 + 0.6 * point.glow; }
        else stir(mark, point, time);
        pen.globalAlpha = mark.opacity;
        pen.fillRect(width / 2 + mark.x * width * 1.04, height / 2 + mark.y * height * 1.04, 0.75 * scale, 0.75 * scale);
      }
    }
    pen.globalAlpha = 1;
  }

  const flying = (now: number) => !still() && (now - since < FLIGHT || waves.length > 0 || grains.length > 0 || adding);
  const swimming = (now: number) => !still() && (rate > 0 || goal(now) > 0 || mouse.on > 0 || dim !== hush());
  const working = () => !still() && [...specks.values()].some(speck => speck.seen);

  function paint(now: number) {
    const elapsed = Math.min(100, now - last);
    last = now;
    if (stale || flying(now) || swimming(now)) { stale = false; paintLogo(now, elapsed); }
    paintGrains(now);
    if (!still()) for (const [canvas, speck] of specks) if (speck.seen) paintSpeck(canvas, speck, now);
  }

  function tick() {
    frame = 0;
    if (off()) return;
    const now = performance.now();
    if (stale || flying(now) || now - last >= QUIET) paint(now);
    if (stale || flying(now) || swimming(now) || working()) wake();
  }
  function wake() { if (!frame && !off()) frame = requestAnimationFrame(tick); }

  function release(next: Grain[]) {
    if (off() || still() || document.hidden) return;
    grains.push(...next);
    wake();
  }

  /** Couleur, contraste ou mouvement du système : tout se redessine une fois, y compris ce qui ne bouge pas. */
  function refresh() {
    if (!sky) return;
    const style = getComputedStyle(document.documentElement);
    ink = style.getPropertyValue("--text").trim() || ink;
    amber = style.getPropertyValue("--amber").trim() || amber;
    sky.hidden = off();
    air!.hidden = true;
    if (still()) { from = to; since = -FLIGHT; waves = []; grains = []; }
    for (const [canvas, speck] of specks) dress(canvas, speck);
    stale = true;
    wake();
  }

  /** Reprend la couleur du texte autour d'un petit dessin et le peint une fois : en mouvement réduit, il en reste là. */
  function dress(canvas: HTMLCanvasElement, speck: { kind: Speck; ink: string }) {
    speck.ink = getComputedStyle(canvas).color;
    paintSpeck(canvas, speck, performance.now());
  }

  function listen() {
    const passive = { passive: true, capture: true } as const;
    const touch = () => { touched = performance.now(); wake(); };
    addEventListener("pointermove", event => {
      if (event.pointerType !== "mouse") return;
      Object.assign(mouse, { toX: event.clientX, toY: event.clientY, goal: 1 });
      touch();
    }, passive);
    document.documentElement.addEventListener("pointerleave", () => { mouse.goal = 0; });
    for (const name of ["wheel", "keydown"] as const) addEventListener(name, touch, passive);
    // Un logo posé dans le contenu défile avec lui. Celui du fond reste en place : le fil, qui suit la réponse, ne coûte rien.
    addEventListener("scroll", () => { if (shown && shown.role !== "back") settle(true); }, passive);
    addEventListener("pointerdown", event => {
      touch();
      const act = event.target instanceof Element ? event.target.closest(ACTS) : null;
      if (event.button !== 0 || !act || act.matches(":disabled") || off()) return;
      const now = performance.now();
      release(burst(event.clientX, event.clientY, now));
      if (!shown?.busy && !still()) waves.push({ x: event.clientX, y: event.clientY, at: now });
    }, passive);
    // L'onglet ou la ligne qu'un clic vient de choisir ailleurs dans la page : les points y mènent l'œil.
    addEventListener("click", event => {
      const act = event.target instanceof Element ? event.target.closest(ACTS) : null;
      if (!act || off() || still()) return;
      const before = new Set(document.querySelectorAll(CHOSEN)), start = boxOf(act);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (shown?.plain) return;
        for (const chosen of document.querySelectorAll(CHOSEN)) {
          if (before.has(chosen) || chosen === act || act.contains(chosen) || chosen.contains(act)) continue;
          const end = boxOf(chosen);
          if (end.width) return release(carry(start, end, 18, performance.now()));
        }
      }));
    }, passive);
    addEventListener("input", event => {
      if (event.target instanceof HTMLTextAreaElement && event.target.closest(".composer")) {
        const box = boxOf(event.target.closest(".composer")!), now = performance.now();
        release([lift(box, now)]);
      }
    }, passive);
  }

  const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => settle());
  // Un petit dessin hors de vue ne coûte rien : une longue liste d'agents n'anime que ses lignes visibles.
  const sight = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const speck = specks.get(target as HTMLCanvasElement);
      if (!speck) continue;
      speck.seen = isIntersecting;
      if (isIntersecting && !off()) dress(target as HTMLCanvasElement, speck);
    }
    wake();
  });

  return {
    /** Pose les deux canvas dans la page. Avant cet appel, les vues déclarent leurs emplacements sans rien dessiner. */
    start(body: HTMLElement): void {
      if (sky) return;
      const layer = (name: string) => {
        const canvas = document.createElement("canvas");
        canvas.className = `particles ${name}`;
        canvas.setAttribute("aria-hidden", "true");
        return canvas;
      };
      sky = layer("sky");
      air = layer("air");
      body.prepend(sky);
      body.append(air);
      reduced = matchMedia("(prefers-reduced-motion: reduce)");
      forced = matchMedia("(forced-colors: active)");
      touched = last = performance.now();
      reduced.addEventListener("change", refresh);
      forced.addEventListener("change", refresh);
      new MutationObserver(refresh).observe(document.documentElement, { attributeFilter: ["data-theme"] });
      sizes?.observe(body);
      listen();
      refresh();
      settle();
    },
    /** Une vue offre un emplacement au logo. Rend de quoi le retirer. */
    moor(next: Berth): () => void {
      // Ce qui l'entoure aussi : un titre qui passe à la ligne ou une saisie qui grandit le déplacent sans changer sa taille.
      const parent = next.element.parentElement, around = next.role !== "back" ? [...parent?.children ?? [], ...parent?.parentElement?.children ?? []] : [];
      const watched = new Set([next.element, ...parent ? [parent] : [], ...around]);
      berths.add(next);
      for (const element of watched) sizes?.observe(element);
      settle();
      return () => {
        berths.delete(next);
        for (const element of watched) sizes?.unobserve(element);
        // La vue suivante peut se monter dans le même rendu : ne chercher la nouvelle place qu'ensuite.
        queueMicrotask(() => settle());
      };
    },
    /** L'emplacement montre autre chose, ou son tour commence ou finit. */
    shift(berth: Berth, change: Partial<Pick<Berth, "id" | "busy">>): void {
      Object.assign(berth, change);
      settle();
    },
    /** Ce qu'une vue ajoute au logo vient de changer : le redessiner, même s'il était arrêté. */
    touch(): void { touched = performance.now(); stale = true; wake(); },
    /** Le centre du logo, une fois posé. */
    center: () => ({ x: to.x, y: to.y }),
    /** Des grains vont d'un endroit de la page à un autre. */
    carry(start: Box, end: Box, count: number): void { release(carry(start, end, count, performance.now())); },
    /** Un petit dessin de la page : bille d'état, filet de cellule, logo d'attente. */
    speck(canvas: HTMLCanvasElement, kind: Speck): () => void {
      specks.set(canvas, { kind, seen: false, ink });
      sight?.observe(canvas);
      return () => { sight?.unobserve(canvas); specks.delete(canvas); };
    },
    /** Une vue vient de changer : un front de grains la traverse. */
    sweep(element: Element): void {
      const box = boxOf(element);
      if (sky && box.width && box.height) release(sweep(box, performance.now()));
    },
    /** Un message part de cette page, depuis ce bouton. */
    depart(button: Element): void { sent = { from: boxOf(button), at: performance.now() }; },
    /** Sa bulle apparaît dans le fil : des points partis du bouton en dessinent le contour. Rien pour un message venu d'ailleurs. */
    deliver(bubble: Element): void {
      const now = performance.now(), start = sent, end = boxOf(bubble);
      sent = undefined;
      if (sky && start && now - start.at < 5000 && start.from.width && end.width) release(carry(start.from, end, 56, now));
    },
  };
}

export const particles = createParticles();

import { Component, createRef } from "preact";
import type { ComponentChildren } from "preact";

/** Au-delà, les lignes sont hors de l'écran : les mesurer ne servirait à rien. */
const WATCHED = 60;
/** Course d'une nouvelle ligne quand rien ne bouge autour d'elle. */
const RISE = 6;
const TIMING = { duration: 340, easing: "cubic-bezier(.22, .8, .22, 1)" };

interface Props { class: string; /** Vrai quand le fil suit sa fin : ailleurs, le navigateur garde déjà la place lue. */ moving(): boolean; /** Replace le défilement avant de mesurer. */ settle(): void; children: ComponentChildren }
interface Before { rows: Map<Element, number>; /** Place de la ligne d'attente, hors de la suite. */ waiting?: number }

/**
 * Suite de lignes : celles que le repli déplace glissent jusqu'à leur nouvelle place, et une nouvelle ligne de travail monte avec elles en fondu.
 * Un tour redessine le fil plusieurs fois par seconde : un mouvement en cours continue, et ne repart que si sa destination change.
 */
export class Glide extends Component<Props, object> {
  private readonly root = createRef<HTMLDivElement>();
  private readonly moves = new WeakMap<Element, { animation: Animation; target: number }>();

  private rows(): HTMLElement[] { return ([...this.root.current?.children ?? []] as HTMLElement[]).slice(-WATCHED); }
  private waiting(): Element | undefined { return [...this.root.current?.parentElement?.children ?? []].find(line => line.classList.contains("working")); }

  override getSnapshotBeforeUpdate(): Before | undefined {
    // Un fil caché, sous le panneau d'une petite fenêtre, n'a pas de places à comparer.
    if (!this.root.current?.getClientRects().length || !this.props.moving() || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Là où on voit la ligne, même en mouvement.
    return { rows: new Map(this.rows().map(row => [row, row.getBoundingClientRect().top])), waiting: this.waiting()?.getBoundingClientRect().top };
  }

  override componentDidUpdate(_props: Props, _state: object, before?: Before): void {
    const root = this.root.current;
    if (!before || !root) return;
    this.props.settle();
    // `offsetTop` ignore les mouvements en cours : c'est la place où la ligne s'arrêtera.
    const origin = root.getBoundingClientRect().top - root.offsetTop;
    const places = this.rows().map(row => ({ row, top: origin + row.offsetTop, was: before.rows.get(row) }));
    const replaced = [...before.rows].flatMap(([row, top]) => row.isConnected ? [] : [top]);
    const last = places.findLast(place => place.was !== undefined), shift = last ? Math.max(0, last.was! - last.top) : 0;
    for (const { row, top, was } of places) {
      if (was !== undefined) { this.move(row, was, top); continue; }
      // Une ligne qui en remplace une autre au même endroit n'a pas à clignoter.
      if (!row.classList.contains("step") || replaced.some(place => Math.abs(place - top) < 4)) continue;
      // Elle prend la suite de la ligne d'attente, grise : partir de rien laisserait un trou entre les deux.
      const follows = before.waiting !== undefined && !this.waiting() && Math.abs(before.waiting - top) < 12;
      row.animate([{ opacity: follows ? .4 : 0 }, { opacity: 1 }], TIMING);
      if (!follows) this.move(row, top + Math.max(RISE, Math.min(shift, row.offsetHeight)), top);
    }
  }

  private move(row: HTMLElement, from: number, to: number): void {
    const current = this.moves.get(row);
    if (current?.animation.playState === "running" && Math.abs(current.target - to) < 1) return;
    current?.animation.cancel();
    if (Math.abs(from - to) < 1 || Math.abs(from - to) > innerHeight) return;
    this.moves.set(row, { animation: row.animate([{ transform: `translateY(${from - to}px)` }, { transform: "none" }], TIMING), target: to });
  }

  override render() { return <div ref={this.root} class={this.props.class}>{this.props.children}</div>; }
}

import { Component, createRef } from "preact";
import type { ComponentChildren } from "preact";

/** Au-delà, les lignes sont hors de l'écran : les mesurer ne servirait à rien. */
const WATCHED = 60;
const TIMING = { duration: 180, easing: "cubic-bezier(.2, 0, 0, 1)" };

interface Props { class: string; /** Vrai quand le fil suit sa fin : ailleurs, le navigateur garde déjà la place lue. */ moving(): boolean; /** Replace le défilement avant de mesurer. */ settle(): void; children: ComponentChildren }

/** Suite de lignes : celles que le repli déplace glissent jusqu'à leur nouvelle place, une nouvelle ligne de travail apparaît en fondu. */
export class Glide extends Component<Props, object> {
  private readonly root = createRef<HTMLDivElement>();
  private animations: Animation[] = [];

  private rows(): Element[] { return [...this.root.current?.children ?? []].slice(-WATCHED); }

  override getSnapshotBeforeUpdate(): Map<Element, number> | undefined {
    if (!this.props.moving() || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Une ligne encore en mouvement repart de là où on la voit.
    return new Map(this.rows().map(row => [row, row.getBoundingClientRect().top]));
  }

  override componentDidUpdate(_props: Props, _state: object, before?: Map<Element, number>): void {
    for (const animation of this.animations) animation.cancel();
    this.animations = [];
    if (!before) return;
    this.props.settle();
    const places = this.rows().map(row => ({ row, top: row.getBoundingClientRect().top }));
    const replaced = [...before].flatMap(([row, top]) => row.isConnected ? [] : [top]);
    for (const { row, top } of places) {
      const was = before.get(row);
      if (was === undefined) {
        // Une ligne qui en remplace une autre au même endroit n'a pas à clignoter.
        if (row.classList.contains("step") && !replaced.some(place => Math.abs(place - top) < 4)) this.animations.push(row.animate([{ opacity: 0 }, { opacity: 1 }], TIMING));
      } else if (Math.abs(was - top) >= 1 && Math.abs(was - top) < innerHeight) {
        this.animations.push(row.animate([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], TIMING));
      }
    }
  }

  override render() { return <div ref={this.root} class={this.props.class}>{this.props.children}</div>; }
}

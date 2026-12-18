// Widgets d'agent du faux moteur : le vrai tableau des widgets (WidgetBoard), branché au hub comme dans la session.
// Un widget montré avant l'ouverture de la page lui est rejoué par le hub ; un widget montré après lui arrive en direct.
import { WidgetBoard } from "../../../src/widgets.ts";
import type { FakeEngine } from "./fake-engine.ts";

const boards = new WeakMap<FakeEngine, WidgetBoard>();

function board(engine: FakeEngine): WidgetBoard {
  let widgets = boards.get(engine);
  if (!widgets) {
    widgets = new WidgetBoard();
    boards.set(engine, widgets);
    engine.bind({ widgets });
  }
  return widgets;
}

/** L'agent montre un widget épinglé, comme `ui.show(html, title=…, pin=True)` hors de toute cellule. */
export function pinWidget(engine: FakeEngine, title: string, html: string): void {
  board(engine).handle({ type: "ui.show", title, html, data: null, cell: null, pin: true }, new AbortController().signal);
}

/** Bloc de taille fixe, comme une rangée de cartes qui ne se replie pas. */
export function blockHtml(width: number, height: number): string {
  return `<div id="bloc" style="width:${width}px;height:${height}px;border:1px solid var(--line-strong);border-radius:8px">Bloc de ${width} sur ${height}</div>`;
}

/** Paragraphe fluide de `words` mots : il remplit la largeur qu'on lui donne et se replie. */
export function textHtml(words: number): string {
  const text = Array.from({ length: words }, (_, index) => ["widget", "épinglé", "texte", "ligne", "mesure"][index % 5]).join(" ");
  return `<p id="texte" style="margin:0">${text}</p>`;
}

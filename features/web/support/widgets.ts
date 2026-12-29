// Widgets d'agent du faux moteur : le vrai tableau des widgets (WidgetBoard), branché au hub comme dans la session.
// Un widget montré avant l'ouverture de la page lui est rejoué par le hub ; un widget montré après lui arrive en direct.
import { WidgetBoard } from "../../../src/widgets.ts";
import type { WidgetEvent, WidgetState } from "../../../src/widgets.ts";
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

/**
 * L'agent montre dans le fil, hors de toute cellule, un widget qui le réveille sur `name` (`ui.show(…, wake=[name])`).
 * Son script émet `name` `times` fois de lui-même, comme une minuterie, en comptant « N émis », puis à chaque clic sur son bouton.
 */
export function showWakingWidget(engine: FakeEngine, title: string, name: string, times: number, button: string): void {
  const html = `<p id="emis">0 émis</p><button>${button}</button><script>
let sent = 0;
const timer = setInterval(() => {
  octave.emit(${JSON.stringify(name)}, { minuterie: sent });
  document.getElementById("emis").textContent = ++sent + " émis";
  if (sent === ${times}) clearInterval(timer);
}, 100);
document.querySelector("button").addEventListener("click", () => octave.emit(${JSON.stringify(name)}, { clic: true }));
</script>`;
  board(engine).handle({ type: "ui.show", title, html, data: null, cell: null, wake: [name] }, new AbortController().signal);
}

/** L'agent montre un widget dans le fil, hors de toute cellule : le vrai tableau l'ouvre et son journal garde `widget_shown`. */
export function showWidget(engine: FakeEngine, title: string, html: string, data: unknown = null): WidgetState {
  const { id } = board(engine).handle({ type: "ui.show", title, html, data, cell: null }, new AbortController().signal) as { id: string };
  const widget = board(engine).list().find(item => item.id === id);
  if (!widget) throw new Error(`Widget « ${title} » introuvable après affichage.`);
  engine.trace({ type: "widget_shown", agentId: "main", widgetId: widget.id, cellId: widget.cellId, title: widget.title,
    htmlChars: widget.html.length, dataChars: JSON.stringify(widget.data ?? null).length } as never);
  return widget;
}

/** Rouvre sur le tableau un widget sauvegardé, par `WidgetBoard.restore`, comme une session reprise. */
export function restoreWidget(engine: FakeEngine, widget: { id: string; title: string; html: string; cellId: string | null; pinned?: boolean; data?: unknown }): WidgetState {
  if (!/^w\d+-[0-9a-f]{4}$/.test(widget.id)) throw new Error(`Identifiant de widget invalide : ${widget.id}.`);
  const state: WidgetState = {
    id: widget.id, agentId: "main", cellId: widget.cellId, title: widget.title, html: widget.html, data: widget.data ?? null,
    pinned: widget.pinned === true, version: 1, createdAt: new Date().toISOString(),
  };
  const result = board(engine).restore([state]);
  if (result.restored !== 1) throw new Error(`Widget « ${widget.title} » non restauré (${result.ignored} ignoré).`);
  return state;
}

/** L'agent ferme un widget ouvert, comme `await w.close()` : le vrai tableau émet sa trame de fermeture. */
export function closeWidget(engine: FakeEngine, id: string): void {
  board(engine).handle({ type: "ui.close", id }, new AbortController().signal);
}

/** L'agent renvoie la donnée d'un widget, comme `await w.update(data)`. */
export function updateWidget(engine: FakeEngine, id: string, data: unknown): void {
  board(engine).handle({ type: "ui.update", id, data }, new AbortController().signal);
}

/** L'agent prend ces événements dans un gestionnaire, comme `w.on(name)` : il les traite sans tour, jusqu'à la fermeture du widget. */
export function listenWidget(engine: FakeEngine, id: string, names: string[], handler: (event: WidgetEvent) => void): void {
  const widgets = board(engine), { signal } = new AbortController();
  widgets.handle({ type: "ui.listen", id, names }, signal);
  const next = async (): Promise<void> => {
    for (;;) handler(await (widgets.handle({ type: "ui.next", id }, signal) as WidgetEvent | Promise<WidgetEvent>));
  };
  next().catch(() => { /* Widget fermé avec le scénario : l'écoute s'arrête. */ });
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

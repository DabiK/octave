// Vues en composants du faux moteur : la spec et les données que `ui.view` enverrait, sur le vrai tableau des widgets.
// L'agent simulé garde ses lignes, écoute les clics par les mêmes requêtes que `w.on`, et renvoie ses données comme `w.update`.
import { listenWidget, showWidget, updateWidget } from "./widgets.ts";
import type { FakeEngine } from "./fake-engine.ts";

type Row = Record<string, unknown>;
export interface AgentView {
  title: string;
  /** Fichiers dont la personne a demandé la priorité, dans l'ordre. */
  priorities: string[];
  /** Réponses reçues, dans l'ordre : « nom : réponse ». */
  answers: string[];
  /** Lignes que la personne tranche, avec son avis. */
  items: Row[];
  /** Lignes d'une donnée, à modifier puis à renvoyer par `send`. */
  rows(name: string): Row[];
  send(): void;
}

const MOUNT = `<div id="root"></div><script>
const drawn = octave.view("#root", octave.data);
octave.on("data", d => drawn.update(d));
</script>`;

function show(engine: FakeEngine, title: string, view: unknown[], data: Record<string, unknown>): AgentView & { id: string } {
  const { id } = showWidget(engine, title, MOUNT, { view, data });
  return { id, title, priorities: [], answers: [], items: [], rows: name => data[name] as Row[], send: () => updateWidget(engine, id, { view, data }) };
}

/** Trois essais de deux outils sur Sol, un sur Astra : des chiffres, des points et un onglet par modèle. */
export function benchView(engine: FakeEngine, title: string): AgentView {
  return show(engine, title, [
    { title: "Octave coûte {ecart} % de moins" },
    { cards: "totaux", label: "outil", value: "cout", unit: "$", digits: 2, color: "outil" },
    { dots: "essais", label: "tache", value: "cout", unit: "$", color: "outil", hollow: "ratée", tabs: "modele" },
  ], { ecart: 21, totaux: [{ outil: "Octave", cout: 14.69 }, { outil: "Codex", cout: 18.63 }], essais: [
    { tache: "opa", outil: "Octave", cout: 0.87, modele: "Sol", ratée: false }, { tache: "opa", outil: "Codex", cout: 1.19, modele: "Sol", ratée: false },
    { tache: "kea", outil: "Codex", cout: 0.63, modele: "Sol", ratée: true }, { tache: "opa", outil: "Codex", cout: 2.89, modele: "Astra", ratée: false }] });
}

/** L'agent note chaque avis dans la ligne tranchée, puis renvoie ses données. */
function reviewed(engine: FakeEngine, view: AgentView & { id: string }, items: string): AgentView {
  view.items = view.rows(items);
  listenWidget(engine, view.id, ["avis", "priorite"], ({ name, value }) => {
    const choice = value as { index: number; label: string; action?: string };
    if (name === "priorite") { view.priorities.push(choice.label); return; }
    view.answers.push(choice.label + " : " + choice.action);
    view.items[choice.index]!.avis = choice.action;
    view.send();
  });
  return view;
}

/** Une carte de fichiers et deux constats à trier. Le premier texte tient sur trois lignes : une fois tranché, le bouton du second arrive sous la souris. */
export function reviewView(engine: FakeEngine, title: string): AgentView {
  return reviewed(engine, show(engine, title, [{ columns: [
    [{ treemap: "fichiers", label: "chemin", value: "lignes", state: "etat", hollow: "ignoré", emit: "priorite" }],
    [{ list: "constats", title: "Constats", label: "titre", choice: "avis", actions: ["Corriger", "Écarter"], emit: "avis", children: [{ text: "{texte}" }] }],
  ] }], { fichiers: [{ chemin: "src/session.ts", lignes: 600, etat: null }, { chemin: "src/cli.ts", lignes: 300, etat: null }],
    constats: [{ titre: "Une file vidée deux fois", texte: "Le second passage journalise une erreur que personne ne lit, puis relance toute la fermeture de la session.", avis: null }, { titre: "Un cas sans test", texte: "Rien ne le couvre.", avis: null }] }), "constats");
}

/** Deux variantes à comparer : chaque carte contient les barres de ses propres mesures. */
export function variantsView(engine: FakeEngine, title: string): AgentView {
  const measures = (lecture: number, ecriture: number) => [{ cas: "lecture", ms: lecture }, { cas: "écriture", ms: ecriture }];
  return reviewed(engine, show(engine, title, [
    { cards: "variantes", label: "titre", value: "ms", unit: "ms", choice: "avis", actions: ["Garder", "Écarter"], emit: "avis", children: [{ bars: "temps", label: "cas", value: "ms" }] },
  ], { variantes: [{ titre: "Mémoire", ms: 12, temps: measures(4, 12), avis: null }, { titre: "Journal", ms: 31, temps: measures(9, 31), avis: null }] }), "variantes");
}

// Coloration syntaxique du code des réponses et des cellules. highlight.js, par lowlight, découpe le code en un arbre
// de données, jamais en HTML ; on l'aplatit en jetons de texte que la vue rend en <span>. Un langage absent ou inconnu,
// ou un code trop long, reste du texte brut. Ce module tourne dans le worker de coloration (highlight-worker.ts) :
// une grammaire lente sur un texte piégé ne gèle jamais la page.
import { common, createLowlight } from "lowlight";
import type { ElementContent, RootContent } from "hast";

/** Au-delà, le code reste brut sans même être confié au worker. */
export const MAX_HIGHLIGHT = 30_000;

/** Fragment de code : son texte exact, et les classes highlight.js de l'élément le plus proche qui le porte. */
export interface Token {
  text: string;
  kind?: string;
}

// Les 37 langages courants de highlight.js, avec leurs alias (py, ts, sh, yml…).
const lowlight = createLowlight(common);

/** Jetons du code dans ce langage, ou `undefined` quand il reste en texte brut. Les jetons redonnent le texte exact. */
export function highlightCode(lang: string, text: string): Token[] | undefined {
  const name = lang.trim().toLowerCase();
  if (!name || text.length > MAX_HIGHLIGHT) return undefined;
  try {
    if (!lowlight.registered(name)) return undefined;
    const tokens: Token[] = [];
    // Parcours itératif : un texte piégé (`${` répété) imbrique des milliers de niveaux, qu'une récursion ne tiendrait pas.
    const stack: { nodes: (RootContent | ElementContent)[]; index: number; kind: string | undefined }[] =
      [{ nodes: lowlight.highlight(name, text).children, index: 0, kind: undefined }];
    while (stack.length) {
      const frame = stack.at(-1)!;
      const node = frame.nodes[frame.index++];
      if (!node) { stack.pop(); continue; }
      if (node.type === "text") {
        const last = tokens.at(-1);
        if (last && last.kind === frame.kind) last.text += node.value;
        else tokens.push(frame.kind ? { text: node.value, kind: frame.kind } : { text: node.value });
      } else if (node.type === "element") {
        const classes = node.properties.className;
        // Le jeton le plus proche l'emporte : une interpolation dans une chaîne garde sa propre couleur.
        stack.push({ nodes: node.children, index: 0, kind: Array.isArray(classes) && classes.length ? classes.join(" ") : frame.kind });
      }
    }
    return tokens;
  } catch {
    return undefined;
  }
}

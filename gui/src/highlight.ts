// Coloration syntaxique du code des réponses et des cellules. highlight.js, par lowlight, découpe le code en un arbre
// de données, jamais en HTML ; on l'aplatit en jetons de texte que la vue rend en <span>. Un langage absent ou inconnu,
// ou un code trop long, reste du texte brut. Aucun réseau : les grammaires sont dans la page construite.
import { common, createLowlight } from "lowlight";
import type { ElementContent, RootContent } from "hast";

/** Au-delà, le code reste brut : la page reste fluide pendant qu'une longue réponse s'écrit. */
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
  if (!name || text.length > MAX_HIGHLIGHT || !lowlight.registered(name)) return undefined;
  let tree: ReturnType<typeof lowlight.highlight>;
  try { tree = lowlight.highlight(name, text); } catch { return undefined; }
  const tokens: Token[] = [];
  const walk = (nodes: (RootContent | ElementContent)[], kind: string | undefined) => {
    for (const node of nodes) {
      if (node.type === "text") {
        const last = tokens.at(-1);
        if (last && last.kind === kind) last.text += node.value;
        else tokens.push(kind ? { text: node.value, kind } : { text: node.value });
      } else if (node.type === "element") {
        const classes = node.properties.className;
        // Le jeton le plus proche l'emporte : une interpolation dans une chaîne garde sa propre couleur.
        walk(node.children, Array.isArray(classes) && classes.length ? classes.join(" ") : kind);
      }
    }
  };
  walk(tree.children, undefined);
  return tokens;
}

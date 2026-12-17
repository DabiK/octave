// Worker de coloration : reçoit un bloc de code, renvoie ses jetons (ou `null` pour du texte brut). Les grammaires de
// highlight.js ne sont chargées qu'ici, hors du fil principal et du premier chargement de la page.
import { highlightCode } from "./highlight.ts";
import type { HighlightReply, HighlightRequest } from "./highlight-client.ts";

const scope = self as unknown as {
  onmessage: ((event: { data: HighlightRequest }) => void) | null;
  postMessage(reply: HighlightReply): void;
};

scope.onmessage = ({ data }) => {
  scope.postMessage({ id: data.id, tokens: highlightCode(data.lang, data.text) ?? null });
};

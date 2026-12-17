import { useEffect, useState } from "preact/hooks";
import { highlighter } from "../../lib/highlight-client.ts";
import type { Highlight } from "../../lib/highlight-client.ts";

/**
 * Code coloré selon son langage, à placer dans un `<pre>` ou un `<code>`. Sans langage connu, le texte brut.
 * Les jetons deviennent des `<span>` : aucun HTML n'est interprété. Ils viennent du worker de coloration ; en attendant,
 * le bloc garde sa coloration précédente quand il ne fait que s'allonger (réponse en cours), sinon il s'affiche brut.
 */
export function Highlighted({ lang, text }: { lang: string; text: string }) {
  const [shown, setShown] = useState<{ lang: string; text: string; tokens: Highlight }>();
  const known = lang ? highlighter.cached(lang, text) : null;
  useEffect(() => {
    if (!lang || known !== undefined) return;
    return highlighter.request(lang, text, tokens => setShown({ lang, text, tokens }));
  }, [lang, text, known]);
  let tokens: Highlight = null, tail = text;
  if (known !== undefined) { tokens = known; tail = ""; }
  else if (shown?.tokens && shown.lang === lang && text.startsWith(shown.text)) { tokens = shown.tokens; tail = text.slice(shown.text.length); }
  if (!tokens) return <>{text}</>;
  return <>{tokens.map((token, index) => token.kind ? <span key={index} class={token.kind}>{token.text}</span> : token.text)}{tail}</>;
}

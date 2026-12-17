import { useMemo } from "preact/hooks";
import { highlightCode } from "../highlight.ts";

/**
 * Code coloré selon son langage, à placer dans un `<pre>` ou un `<code>`. Sans langage connu, le texte brut.
 * Les jetons deviennent des `<span>` : aucun HTML n'est interprété. Le découpage n'est refait que si le code change,
 * donc un bloc déjà fermé ne se recolore pas à chaque morceau d'une réponse en cours.
 */
export function Highlighted({ lang, text }: { lang: string; text: string }) {
  const tokens = useMemo(() => highlightCode(lang, text), [lang, text]);
  if (!tokens) return <>{text}</>;
  return <>{tokens.map((token, index) => token.kind ? <span key={index} class={token.kind}>{token.text}</span> : token.text)}</>;
}

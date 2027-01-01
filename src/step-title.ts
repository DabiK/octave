/** Une ligne entière en gras, sans autre gras à l'intérieur. */
const title = /^\*\*([^*\n]+)\*\*$/;
const maxTitleChars = 120;

/**
 * Titre que le modèle donne à son étape : la dernière ligne entièrement en gras de sa réflexion lisible
 * (« **Running npm run check** » chez GPT). Une réflexion en prose, un titre encore incomplet ou une phrase entière n'en donnent pas.
 */
export function stepTitle(thinking: string): string | undefined {
  const line = thinking.split("\n").map(text => text.trim()).findLast(text => title.test(text));
  const text = line && title.exec(line)?.[1]?.trim();
  return text && text.length <= maxTitleChars ? text : undefined;
}

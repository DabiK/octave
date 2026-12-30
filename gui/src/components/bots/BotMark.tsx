import type { BotState } from "../../protocol/bots.ts";

/** Figure de points propre à chaque bot, symétrique, tirée de son identifiant. Sa teinte suit l'état, que le texte à côté dit aussi. */
export function BotMark({ id, state, size = 18 }: { id: string; state?: BotState; size?: number }) {
  let hash = 7, order = 0;
  for (const letter of id) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  const dots = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) {
    hash = (Math.imul(hash, 1103515245) + 12345) >>> 0;
    const radius = (hash >>> 16) % 10 < 4 ? 1.85 : (hash >>> 20) % 3 ? 0.55 : 1.1;
    for (const at of x === 2 ? [2] : [x, 4 - x]) dots.push(<circle key={`${at}${y}`} cx={2 + at * 4} cy={2 + y * 4} r={radius} style={{ "--i": order++ % 7 }} />);
  }
  return <svg class={`bot-mark ${state ?? ""}`} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">{dots}</svg>;
}

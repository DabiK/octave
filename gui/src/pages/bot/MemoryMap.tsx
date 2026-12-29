import { useEffect, useRef, useState } from "preact/hooks";
import type { BotFact } from "../../protocol/bots.ts";
import { ARMS_BY_SIZE, ARM_COUNT, memoryMap } from "../../particles/memory.ts";
import type { Light } from "../../particles/memory.ts";
import { LogoBerth } from "../../particles/Particles.tsx";

export const topOf = (subject: string) => subject.split("/")[0]!;
export interface Topic { name: string; count: number; arm: number }

/** Bras tenus par chaque bot, tant que la fenêtre vit : un sujet ne change pas de bras parce qu'un autre grandit. */
const held = new Map<string, Map<string, number>>();
/** Les grands sujets, du plus fourni au plus petit. Au-delà de huit, les derniers partagent le plus petit bras. */
export function topics(bot: string, facts: readonly BotFact[]): Topic[] {
  const counts = new Map<string, number>();
  for (const fact of facts) counts.set(topOf(fact.subject), (counts.get(topOf(fact.subject)) ?? 0) + 1);
  const arms = held.get(bot) ?? new Map<string, number>(), last = ARMS_BY_SIZE.at(-1)!;
  held.set(bot, arms);
  for (const name of [...arms.keys()]) if (!counts.has(name)) arms.delete(name);
  const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [name] of sorted) if (!arms.has(name)) {
    const taken = new Set(arms.values());
    arms.set(name, ARMS_BY_SIZE.find(arm => !taken.has(arm)) ?? last);
  }
  return sorted.map(([name, count]) => ({ name, count, arm: arms.get(name)! }));
}
/** Un souvenir souvent relu brille plus fort. */
export const weight = (fact: BotFact) => Math.min(1, Math.log(1 + fact.reads) / 3.4);

/** Bout de chaque bras, en pourcentage du carré de la pieuvre, et côté où s'écrit le sujet. */
const TIPS: [number, number, "up" | "right" | "down" | "left"][] = [[82.5, 9.5, "up"], [98, 46, "right"], [91, 71.5, "right"], [68, 87, "right"], [15.6, 86, "down"], [5, 58, "left"], [19.5, 34, "left"], [44, 18, "up"]];

/**
 * La pieuvre d'Octave porte la mémoire : un bras par sujet, un point par souvenir. Tout ce qu'elle montre se lit aussi dans la liste ;
 * les points sont dessinés sous la page, seuls les sujets sont des boutons.
 */
export function MemoryMap({ bot, lights, topics, subject, says, onSubject, onOpen }: {
  bot: string; lights: Light[]; topics: Topic[]; subject?: string; says(id: string): { text: string; sub: string } | undefined;
  onSubject?(name: string | undefined): void; onOpen?(id: string): void;
}) {
  const square = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ id: string; left: number; top: number }>();
  useEffect(() => { memoryMap.show(lights); }, [lights]);
  const chosen = topics.find(topic => topic.name === subject)?.arm;
  useEffect(() => { memoryMap.focus(chosen); return () => memoryMap.focus(); }, [chosen]);
  useEffect(() => () => memoryMap.hover(), []);
  const under = (event: MouseEvent) => event.target instanceof Element && event.target.closest(".tag") ? undefined : memoryMap.near(event.clientX, event.clientY);
  const point = (id: string | undefined) => {
    if (id === tip?.id) return;
    memoryMap.hover(id);
    const at = id && memoryMap.at(id), box = square.current?.getBoundingClientRect();
    setTip(id && at && box ? { id, left: at.x - box.x, top: at.y - box.y } : undefined);
  };
  const words = tip && says(tip.id);
  // Le dernier bras partagé n'a qu'une étiquette : les autres sujets s'ouvrent depuis la recherche.
  const shared = ARMS_BY_SIZE[ARM_COUNT - 1], single = topics.filter(topic => topic.arm !== shared), rest = topics.filter(topic => topic.arm === shared);
  return (
    <div class="map">
      <div class={`octo ${tip ? "pointing" : ""}`} ref={square} onPointerMove={event => { if (event.pointerType === "mouse") point(under(event)); }} onPointerLeave={() => point(undefined)}
        onClick={event => { const id = under(event); if (id) onOpen?.(id); }}>
        <LogoBerth role="map" id={`bot/${bot}`} layer={memoryMap.layer} frame=".bot-body" />
        <div role="group" aria-label="Subjects">
          {[...single, ...rest.length === 1 ? rest : []].map(({ name, count, arm }) => {
            const [left, top, side] = TIPS[arm]!;
            return <button type="button" key={name} class={`tag ${side} ${name === subject ? "on" : ""}`} style={{ left: `${left}%`, top: `${top}%` }} aria-pressed={name === subject}
              disabled={!onSubject} onClick={() => onSubject?.(name === subject ? undefined : name)}
              onPointerEnter={() => memoryMap.focus(arm)} onPointerLeave={() => memoryMap.focus(chosen)} onFocus={() => memoryMap.focus(arm)} onBlur={() => memoryMap.focus(chosen)}>
              {name}<span>{count}</span></button>;
          })}
          {rest.length > 1 && <span class={`tag static ${TIPS[shared!]![2]}`} style={{ left: `${TIPS[shared!]![0]}%`, top: `${TIPS[shared!]![1]}%` }}>{rest.length} more<span>{rest.reduce((sum, topic) => sum + topic.count, 0)}</span></span>}
        </div>
        {tip && words && <div class="map-tip" role="presentation" style={{ left: `${tip.left}px`, top: `${tip.top + 16}px` }}>{words.text}<span class="sub">{words.sub}</span></div>}
      </div>
    </div>
  );
}

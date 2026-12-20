import { useEffect, useRef, useState } from "preact/hooks";
import type { AgentUpdate } from "../../store/state.ts";
import "./updates.css";

interface Props {
  latest?: AgentUpdate;
  onShow(key: string): void;
}

/** Le fil conserve tout. En rafale, finir la phrase en cours puis passer à la plus récente. */
export function UpdateCapsule({ latest, onShow }: Props) {
  const newest = useRef(latest);
  const remaining = useRef(0);
  const [current, setCurrent] = useState<AgentUpdate>();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    newest.current = latest;
    setCurrent(previous => latest ? previous ?? latest : undefined);
  }, [latest]);

  useEffect(() => {
    if (current) remaining.current = Math.min(10000, 3800 + current.text.length * 36);
  }, [current]);

  useEffect(() => {
    if (!current || hovered || focused) return;
    const start = performance.now();
    const timer = window.setTimeout(() => {
      setCurrent(newest.current === current ? undefined : newest.current);
    }, remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - start));
    };
  }, [current, hovered, focused]);

  const target = current ?? latest;
  return (
    <div class="update-slot">
      <button class={`update-capsule${current ? " speaking" : ""}`} disabled={!target}
        aria-label="Show update in thread"
        onPointerEnter={event => { if (event.pointerType === "mouse") setHovered(true); }}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onKeyDown={event => { if (event.key === "Escape") setCurrent(undefined); }}
        onClick={() => {
          if (!target) return;
          setCurrent(latest !== target ? latest : undefined);
          onShow(target.key);
        }}>
        <span class="update-mark" aria-hidden="true" />
        {current && <span class="update-copy ellipsis" key={current.key}>{current.text}</span>}
      </button>
      <span class="sr-only" role="status" aria-atomic="true">{current?.text}</span>
    </div>
  );
}

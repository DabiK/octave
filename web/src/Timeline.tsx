import { useEffect, useRef, useState } from "react"
import { CANCEL, END, ORDER, MESSAGES, byId, dur, fmt, messagesAt, stateAt } from "./data"
import { useT } from "./store"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { AgentChip } from "./ui-bits"
import { StateGlyph } from "./city/City"

/* La même session en couloirs : rien n'est dessiné après le curseur. */
export function Timeline({ sel, onSelect, sample, insets }: { sel: string | null; onSelect: (id: string) => void; sample: boolean; insets: { top: number; right: number; bottom: number } }) {
  const t = useT()
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ W: 800, H: 500 })
  useEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setSize({ W: el.clientWidth, H: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const narrow = size.W < 560
  const LW = narrow ? 116 : 176
  const top = insets.top + 26
  const TW = Math.max(100, size.W - LW - insets.right - 20)
  const n = ORDER.length
  const LH = Math.max(52, Math.min(92, (size.H - top - insets.bottom - 8) / n))
  const x = (ms: number) => LW + (ms / END) * TW
  const yMid = (i: number) => top + i * LH + LH / 2
  const lane = Object.fromEntries(ORDER.map((a, i) => [a.id, i]))
  const step = TW < 360 ? 5 : 2
  const ticks = Array.from({ length: Math.floor(END / 60000 / step) + 1 }, (_, i) => i * step)

  return (
    <div ref={box} className="absolute inset-0 overflow-hidden bg-[var(--stage)]">
      {ticks.map((m) => (
        <div key={m} className="absolute" style={{ left: x(m * 60000), top: top - 22, bottom: insets.bottom }}>
          <span className="absolute -translate-x-1/2 text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">{m} min</span>
          <div className="absolute top-6 bottom-0 w-px bg-border" />
        </div>
      ))}
      {ORDER.map((a, i) => {
        const s = stateAt(a, t)
        const until = Math.min(t, a.end ?? t)
        const on = a.start <= t
        return (
          <div key={a.id} className={"absolute right-0 left-0 border-b border-border/70 " + (sel === a.id ? "bg-card/70" : "")} style={{ top: top + i * LH, height: LH }}>
            <button type="button" onClick={() => onSelect(a.id)} className="absolute inset-y-0 left-0 flex items-center gap-2 px-3 text-left hover:bg-card/60" style={{ width: LW, paddingLeft: 12 + a.depth * (narrow ? 6 : 12) }}>
              <AgentChip a={a} size="sm" tone="var(--card)" />
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-semibold">{a.name}</span>
                {on && !narrow && <span className="flex items-center gap-1 text-[13px] text-muted-foreground"><StateGlyph s={s} className="size-3" />{s.k === "done" ? "a remis" : s.k === "bad" ? "interrompu" : s.k === "wait" ? "attend" : s.k === "exec" ? "travaille" : "réfléchit"}</span>}
              </span>
            </button>
            {on && (
              <>
                <div className="absolute top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-foreground/20" style={{ left: x(a.start), width: Math.max(2, x(until) - x(a.start)) }} />
                {a.calls.filter((c) => c.s <= t).map((c) => (
                  <div key={c.id} className="absolute w-0.5 rounded-full bg-[var(--think)] opacity-60" style={{ left: x(c.s), top: LH / 2 - 15, height: 6 }} />
                ))}
                {a.cells.filter((c) => c.s <= t).map((c) => {
                  const e = Math.min(c.e, t)
                  const waiting = a.kids.some((k) => byId[k].start < e && (byId[k].end ?? Infinity) > c.s)
                  const bad = c.err && c.e <= t
                  return (
                    <Tooltip key={c.id}>
                      <TooltipTrigger asChild>
                        <button type="button" onClick={() => onSelect(a.id)} aria-label={`${a.name} · ${c.label}`} className="absolute rounded-[4px]"
                          style={{ left: x(c.s), width: Math.max(3, x(e) - x(c.s)), top: LH / 2 - 7, height: 14, background: waiting ? "var(--wait-soft)" : "var(--work)", border: waiting ? "1.5px solid var(--wait)" : "none", boxShadow: bad ? "inset -4px 0 0 var(--alert)" : undefined, opacity: waiting ? 1 : 0.85 }} />
                      </TooltipTrigger>
                      <TooltipContent>{c.label} · {fmt(c.s)}{c.e <= t ? `, ${dur(c.e - c.s)}` : ", en cours"}{waiting ? " · attend ses agents" : ""}{bad ? " · erreur" : ""}</TooltipContent>
                    </Tooltip>
                  )
                })}
                {a.end != null && a.end <= t && (
                  <span className="absolute grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-card" style={{ left: x(a.end), top: LH / 2, background: a.status === "done" ? "var(--done)" : "var(--alert)" }} />
                )}
              </>
            )}
          </div>
        )
      })}
      <svg className="pointer-events-none absolute inset-0" width={size.W} height={size.H}>
        {ORDER.filter((a) => a.parent && a.start <= t).map((a) => {
          const pi = lane[a.parent!], ci = lane[a.id]
          const xs = x(a.start)
          const back = a.end != null && a.end <= t && a.status === "done"
          return (
            <g key={a.id}>
              <path d={`M${xs},${yMid(pi) + 8} L${xs},${yMid(ci) - 10}`} stroke="var(--foreground)" strokeOpacity={0.35} strokeWidth={1.5} fill="none" />
              <path d={`M${xs - 4},${yMid(ci) - 15} L${xs},${yMid(ci) - 9} L${xs + 4},${yMid(ci) - 15}`} stroke="var(--foreground)" strokeOpacity={0.45} strokeWidth={1.5} fill="none" />
              {back && <path d={`M${x(a.end!)},${yMid(ci) - 10} L${x(a.end!)},${yMid(pi) + 8}`} stroke="var(--done)" strokeWidth={1.5} strokeDasharray="3 4" fill="none" />}
            </g>
          )
        })}
        {messagesAt(MESSAGES, t).filter((m) => (sample || !m.sample) && lane[m.from] !== undefined && lane[m.to] !== undefined).map((m) => (
          m.sample ? (
          <g key={m.t}>
            <path d={`M${x(m.t)},${yMid(lane[m.from])} L${x(m.t)},${yMid(lane[m.to])}`} stroke="var(--sample)" strokeWidth={1.5} strokeDasharray="4 3" />
            <circle cx={x(m.t)} cy={yMid(lane[m.to])} r={3.5} fill="var(--sample)" />
          </g>
          ) : (
            <g key={m.seq} stroke="var(--think)" strokeWidth={1.5}>
              <path d={`M${x(m.t)},${yMid(lane[m.from])} L${x(m.t)},${yMid(lane[m.to])}`} opacity={0.75} />
              <circle cx={x(m.t)} cy={yMid(lane[m.to])} r={3.5} fill="var(--card)" />
              {m.delivered !== null && m.delivered <= t && <circle cx={x(m.delivered)} cy={yMid(lane[m.to])} r={3.5} fill="var(--think)" />}
            </g>
          )
        ))}
        {t >= CANCEL && <line x1={x(CANCEL)} x2={x(CANCEL)} y1={top - 4} y2={top + n * LH} stroke="var(--alert)" strokeWidth={2} />}
        <line x1={x(t)} x2={x(t)} y1={top - 4} y2={top + n * LH} stroke="var(--foreground)" strokeWidth={1.5} />
      </svg>
      <span className="absolute -translate-x-1/2 rounded-md bg-foreground px-1.5 text-[13px] leading-5 font-semibold text-background tabular-nums" style={{ left: x(t), top: top - 26 }}>{fmt(t)}</span>
      {t >= CANCEL && <span className="absolute rounded-md bg-[var(--alert)] px-1.5 text-[13px] leading-5 font-semibold text-white" style={{ left: x(CANCEL) - 8, top: top + n * LH + 6, transform: "translateX(-100%)" }}>Ctrl+C</span>}
    </div>
  )
}

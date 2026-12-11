import { Pause, Play } from "lucide-react"
import { END, HALL_START, MARKS, SAMPLE, fmt } from "./data"
import { player, usePlay } from "./store"
import { Button } from "@/components/ui/button"
import { Slider } from "@/components/ui/slider"
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const MARK_COLOR = { start: "var(--muted-foreground)", done: "var(--done)", alert: "var(--alert)" }

/* repères de la couche d'exemple : halle, repère du principal, départs et remises des branches */
const SAMPLE_MARKS = [HALL_START, SAMPLE.checkpoint.t, ...SAMPLE.forks.flatMap((f) => [f.start, f.end])]
const FIRST_FORK = Math.min(...SAMPLE.forks.map((f) => f.start))

export function Player({ compact, sample, hint }: { compact: boolean; sample: boolean; hint: boolean }) {
  const p = usePlay()
  return (
    <div className="relative flex items-center gap-2 rounded-2xl border bg-card/95 p-1.5 pr-2 shadow-[0_8px_24px_-14px_var(--shadow)] backdrop-blur">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon-lg" className="rounded-xl" aria-label={p.playing ? "Pause" : "Lire la session"} onClick={() => player.toggle()}>{p.playing ? <Pause /> : <Play />}</Button>
        </TooltipTrigger>
        <TooltipContent>{p.playing ? "Pause" : "Lire"} · espace</TooltipContent>
      </Tooltip>
      <span className="w-11 text-right text-[15px] font-semibold tabular-nums">{fmt(p.t)}</span>
      <div className="relative min-w-0 flex-1 px-1.5">
        <div className="pointer-events-none absolute inset-x-1.5 -top-2.5 h-2">
          {MARKS.map((m, i) => <span key={i} className="absolute size-1.5 -translate-x-1/2 rounded-full" style={{ left: (m.t / END) * 100 + "%", background: MARK_COLOR[m.k] }} />)}
        </div>
        {sample && (
          <div className="pointer-events-none absolute inset-x-1.5 -bottom-2.5 h-2">
            {SAMPLE_MARKS.map((t, i) => <span key={i} className="absolute h-2 w-0.5 -translate-x-1/2 rounded-full bg-[var(--sample)]" style={{ left: (t / END) * 100 + "%" }} />)}
          </div>
        )}
        <Slider aria-label="Moment de la session" value={[p.t]} min={0} max={END} step={250} onPointerDown={() => player.pause()} onValueChange={(v) => player.setT(v[0])} />
      </div>
      {!compact && <span className="text-[13px] text-muted-foreground tabular-nums">{fmt(END)}</span>}
      {hint && !p.playing && p.t < FIRST_FORK && (
        <div className={"absolute bottom-full mb-2 flex items-center gap-2 rounded-full border border-dashed border-[var(--sample)] bg-card/95 py-1 pr-1 pl-3 text-[13px] whitespace-nowrap shadow-[0_1px_2px_var(--shadow)] " + (compact ? "left-0" : "left-1/2 -translate-x-1/2")}>
          <span className="text-[var(--sample)]">{compact ? `Branches dès ${fmt(FIRST_FORK)}` : `Exemple : halle dès ${fmt(HALL_START)}, branches dès ${fmt(FIRST_FORK)}`}</span>
          <Button size="xs" variant="secondary" className="rounded-full" onClick={() => { player.pause(); player.setT(FIRST_FORK + 60000) }}>Aller à {fmt(FIRST_FORK + 60000)}</Button>
        </div>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="tabular-nums" aria-label="Vitesse de lecture">×{p.speed}</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top">
          <DropdownMenuLabel>Vitesse de lecture</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={String(p.speed)} onValueChange={(v) => player.setSpeed(+v)}>
            {[10, 30, 100].map((s) => <DropdownMenuRadioItem key={s} value={String(s)}>×{s}{s === 30 ? " · la session en 35 s" : ""}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

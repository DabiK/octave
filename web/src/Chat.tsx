import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { ArrowDown, ChevronRight, OctagonX, Send, CornerDownRight } from "lucide-react"
import { CANCEL, FEED, byId, dur, fmt, handin, holderName, missionLine, short, stateAt, type FeedItem } from "./data"
import { useT } from "./store"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { AgentChip } from "./ui-bits"

export function Chat({ sample, onSelect, draft, setDraft, inputRef, className = "" }: { sample: boolean; onSelect: (id: string) => void; draft: string; setDraft: (s: string) => void; inputRef: RefObject<HTMLTextAreaElement | null>; className?: string }) {
  const t = useT()
  const items = FEED.filter((i) => i.t <= t && (i.kind !== "sample" || sample))
  const list = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const [behind, setBehind] = useState(false)
  const seen = useRef(0)
  const main = stateAt(byId.main, t)
  const actionCount = items.reduce((n, i) => n + (i.kind === "actions" ? i.cells.filter((c) => c.s <= t).length : 0), 0)
  useLayoutEffect(() => {
    const el = list.current
    if (el && atBottom.current) el.scrollTop = el.scrollHeight
    if (!atBottom.current && items.length > seen.current) setBehind(true)
    seen.current = items.length
  }, [items.length, actionCount, main.k])
  const toBottom = () => { const el = list.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); atBottom.current = true; setBehind(false) }

  return (
    <section className={"flex min-h-0 flex-col " + className} aria-label="Conversation avec le principal">
      <header className="flex items-baseline gap-2 px-4 pt-4 pb-2">
        <h2 className="text-[17px] font-bold">Conversation</h2>
        <span className="truncate text-[13px] text-muted-foreground">vous ne parlez qu'au principal</span>
      </header>
      <div ref={list} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4" onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; if (atBottom.current) setBehind(false) }}>
        {items.map((i) => <Item key={i.id} i={i} t={t} onSelect={onSelect} />)}
        {t < CANCEL && main.k !== "future" && main.k !== "done" && <Live label={main.k === "wait" ? main.label : main.k === "exec" ? "travaille : " + main.label : "réfléchit"} kind={main.k} since={t - main.since} />}
      </div>
      {behind && (
        <div className="relative h-0">
          <Button size="sm" variant="secondary" className="absolute -top-11 left-1/2 -translate-x-1/2 rounded-full shadow-sm" onClick={toBottom}><ArrowDown />Nouveaux messages</Button>
        </div>
      )}
      <form className="border-t p-3" onSubmit={(e) => e.preventDefault()}>
        <div className="flex items-end gap-2 rounded-xl border bg-card p-1.5 focus-within:ring-3 focus-within:ring-ring/30">
          <label htmlFor="composer" className="sr-only">Écrire au principal</label>
          <textarea id="composer" ref={inputRef} value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} placeholder="Écrire au principal…" className="min-h-11 flex-1 resize-none bg-transparent px-2 py-1.5 text-[16px] leading-6 outline-none placeholder:text-muted-foreground" />
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0}><Button type="submit" size="icon" disabled aria-label="Envoyer"><Send /></Button></span>
            </TooltipTrigger>
            <TooltipContent>Envoi désactivé dans la maquette</TooltipContent>
          </Tooltip>
        </div>
      </form>
    </section>
  )
}

function When({ t }: { t: number }) {
  return <span className="text-[13px] text-muted-foreground tabular-nums">{fmt(t)}</span>
}

function Live({ label, kind, since }: { label: string; kind: string; since: number }) {
  return (
    <div className="flex items-center gap-2 pl-1 text-[14px] text-muted-foreground" aria-live="polite">
      <span className="flex gap-0.5">{[0, 1, 2].map((i) => <span key={i} className="thinkdot size-1.5 rounded-full" style={{ background: kind === "wait" ? "var(--wait)" : kind === "exec" ? "var(--work)" : "var(--think)", animationDelay: i * 0.2 + "s" }} />)}</span>
      <span className="min-w-0 truncate">Le principal {short(label, 60)}</span>
      <span className="ml-auto shrink-0 tabular-nums">{dur(since)}</span>
    </div>
  )
}

function Fold({ summary, children, tone = "" }: { summary: ReactNode; children: ReactNode; tone?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={"rounded-xl " + tone}>
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[14px]">
        <ChevronRight className={"size-3.5 shrink-0 text-muted-foreground transition-transform " + (open ? "rotate-90" : "")} />
        {summary}
      </CollapsibleTrigger>
      <CollapsibleContent className="px-2.5 pb-2">{children}</CollapsibleContent>
    </Collapsible>
  )
}

function Item({ i, t, onSelect }: { i: FeedItem; t: number; onSelect: (id: string) => void }) {
  if (i.kind === "user")
    return (
      <div className="flex flex-col items-end gap-1">
        <div className="max-w-[88%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2.5 text-[15px] leading-6 text-primary-foreground">{i.text}</div>
        <When t={i.t} />
      </div>
    )
  if (i.kind === "actions") {
    const cells = i.cells.filter((c) => c.s <= t)
    const names = [...new Set(cells.map((c) => c.label))]
    return (
      <Fold tone="bg-muted/60" summary={<><span className="shrink-0 font-semibold">{cells.length} action{cells.length > 1 ? "s" : ""} du principal</span><span className="min-w-0 truncate text-muted-foreground">{names.slice(0, 2).join(", ")}</span></>}>
        <ul className="space-y-0.5 border-l pl-3">
          {cells.map((c) => <li key={c.id} className="flex gap-2 text-[14px]"><span className="w-9 shrink-0 text-[13px] text-muted-foreground tabular-nums">{fmt(c.s)}</span><span className="min-w-0 truncate">{c.label}</span></li>)}
        </ul>
      </Fold>
    )
  }
  if (i.kind === "delegate")
    return (
      <div className="rounded-xl border border-dashed bg-card/60 p-2.5">
        <div className="flex flex-wrap items-center gap-1.5 text-[14px]">
          <CornerDownRight className="size-3.5 text-muted-foreground" />
          <span className="text-muted-foreground">Le principal confie {i.agents.length > 1 ? "deux missions en parallèle" : "une mission"} à</span>
          {i.agents.map((a) => (
            <button key={a.id} type="button" onClick={() => onSelect(a.id)} className="flex items-center gap-1 rounded-full bg-muted py-0.5 pr-2 pl-0.5 font-semibold hover:bg-accent">
              <AgentChip a={a} size="sm" tone="var(--card)" />{a.name}
            </button>
          ))}
          <span className="ml-auto"><When t={i.t} /></span>
        </div>
        <Fold summary={<span className="text-muted-foreground">Voir {i.agents.length > 1 ? "les missions" : "la mission"}</span>}>
          {i.agents.map((a) => <p key={a.id} className="mt-1 text-[14px] leading-6"><b>{a.name}</b> · {missionLine(a)}</p>)}
        </Fold>
      </div>
    )
  if (i.kind === "handin") {
    const a = i.agent, h = handin(a)
    return (
      <div className="flex gap-2">
        <button type="button" onClick={() => onSelect(a.id)} aria-label={"Ouvrir la fiche de " + a.name}><AgentChip a={a} tone="var(--done-soft)" /></button>
        <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border bg-card px-3 py-2">
          <div className="flex items-baseline gap-2"><span className="text-[15px] font-semibold">{a.name}</span><span className="text-[14px] text-muted-foreground">a remis</span><span className="ml-auto"><When t={i.t} /></span></div>
          {h.verdict && <Badge className="mt-1 bg-[var(--done-soft)] text-[var(--done)]">{h.verdict}</Badge>}
          {h.isFiles ? (
            <p className="mt-1 text-[14px] leading-6">{a.files.map((f) => f.split("/").pop()).join(", ")} <span className="text-muted-foreground">modifiés, selon lui</span></p>
          ) : (
            <p className="mt-1 line-clamp-2 text-[14px] leading-6 [overflow-wrap:anywhere]">{h.summary}</p>
          )}
          {(h.rest || h.summary.length > 120) && !h.isFiles && (
            <Fold summary={<span className="text-muted-foreground">Lire la remise</span>}>
              <p className="text-[14px] leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">{[h.summary, h.rest].filter(Boolean).join("\n")}</p>
            </Fold>
          )}
        </div>
      </div>
    )
  }
  if (i.kind === "error")
    return (
      <Fold tone="bg-[var(--alert-soft)]" summary={<><OctagonX className="size-4 shrink-0 text-[var(--alert)]" /><span className="min-w-0 truncate"><b className="font-semibold">Erreur Python</b> <span className="text-muted-foreground">· le principal a continué</span></span><span className="ml-auto"><When t={i.t} /></span></>}>
        <p className="mb-1 text-[13px] text-muted-foreground">Le journal omet le texte de l'erreur. Le code de la cellule :</p>
        <pre className="max-h-40 overflow-auto rounded-md bg-card p-2 font-mono text-[13px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">{i.cell.code}</pre>
      </Fold>
    )
  if (i.kind === "cancel")
    return (
      <div className="rounded-xl border border-[var(--alert)] bg-[var(--alert-soft)] p-3">
        <div className="flex items-center gap-2 text-[15px] font-semibold"><OctagonX className="size-4 text-[var(--alert)]" />Session interrompue par Ctrl+C<span className="ml-auto font-normal"><When t={i.t} /></span></div>
        {i.pending.map((a) => <p key={a.id} className="mt-1 text-[14px] leading-6">{a.name} travaillait depuis {dur(CANCEL - a.start)} et n'avait rien remis.</p>)}
        <p className="text-[14px] leading-6 text-muted-foreground">Le contexte et l'état Python sont perdus.</p>
      </div>
    )
  if (i.kind === "reply" || i.kind === "message")
    return (
      <div className="flex gap-2">
        {i.kind === "reply" && <AgentChip a={byId.main} />}
        <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border bg-card px-3 py-2">
          <div className="flex items-baseline gap-2 text-[14px]">
            <b>{i.kind === "reply" ? "principal" : holderName(i.from) + " → principal"}</b>
            <span className="ml-auto"><When t={i.t} /></span>
          </div>
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-[15px] leading-6">{i.text}</p>
          {i.kind === "message" && <p className="text-[13px] text-muted-foreground">{i.delivered !== null && i.delivered <= t ? `Livré à ${fmt(i.delivered)}` : "En attente de livraison"}</p>}
        </div>
      </div>
    )
  if (i.kind === "sample")
    return (
      <div className="flex gap-2">
        <AgentChip a={i.from} tone="var(--sample-soft)" />
        <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-dashed border-[var(--sample)] bg-card px-3 py-2">
          <div className="flex items-baseline gap-2"><span className="text-[15px] font-semibold">{i.from.name}</span><span className="text-[13px] text-[var(--sample)]">exemple</span><span className="ml-auto"><When t={i.t} /></span></div>
          <p className="mt-0.5 text-[14px] leading-6">{i.text}</p>
        </div>
      </div>
    )
  return null
}


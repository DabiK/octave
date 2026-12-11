import { useCallback, useEffect, useRef, useState } from "react"
import { Bug, Building2, ChartGantt, Ellipsis, FlaskConical, Info, Map as MapIcon, MessagesSquare, Sprout, X } from "lucide-react"
import { Toggle } from "@/components/ui/toggle"
import { CANCEL, JUMPS, AGENTS, SESSION, FLOOR_TOK, HALL_ID, byId, forkById, healthAt, isSampleId, pct, stateAt } from "./data"
import { player, usePlay, useT } from "./store"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Button } from "@/components/ui/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { City } from "./city/City"
import { Timeline } from "./Timeline"
import { Chat } from "./Chat"
import { AgentPanel } from "./AgentPanel"
import { ForkPanel, HallPanel } from "./SamplePanels"
import { Player } from "./Player"
import { Quiz } from "./Quiz"

type Mode = "wide" | "mid" | "narrow"
function useMode(): Mode {
  const get = (): Mode => (innerWidth >= 1100 ? "wide" : innerWidth >= 760 ? "mid" : "narrow")
  const [m, setM] = useState<Mode>(get)
  useEffect(() => { const f = () => setM(get()); addEventListener("resize", f); return () => removeEventListener("resize", f) }, [])
  return m
}

export default function App() {
  const mode = useMode()
  const { playing } = usePlay()
  const [view, setView] = useState<"city" | "tl">("city")
  const [sel, setSelRaw] = useState<string | null>("child:4")
  /* un agent réel, ou une branche / la halle quand la couche d'exemple est visible */
  const setSel = (id: string | null) => setSelRaw(id && (byId[id] || (sample && isSampleId(id))) ? id : null)
  const [sample, setSample] = useState(true)
  const [quiz, setQuiz] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  const [draft, setDraft] = useState("")
  const input = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (/TEXTAREA|INPUT|SELECT/.test(el.tagName) || el.isContentEditable || e.defaultPrevented) return
      if (el.closest("[role=menu],[role=dialog],[data-radix-popper-content-wrapper]")) return
      if (e.key === " " && !el.closest("button,[role=slider],[role=menuitem]")) { e.preventDefault(); player.toggle() }
      if (e.key === "Escape") setSel(null)
      const t = player.get().t
      if (e.key === "ArrowRight" && !el.closest("[role=slider]")) { const n = JUMPS.find((v) => v > t + 500); if (n != null) { player.pause(); player.setT(n + 400) } }
      if (e.key === "ArrowLeft" && !el.closest("[role=slider]")) { const p = JUMPS.filter((v) => v < t - 900).pop(); player.pause(); player.setT(p != null ? p + 400 : 0) }
    }
    addEventListener("keydown", f)
    return () => removeEventListener("keydown", f)
  }, [])

  const ask = (text: string) => {
    setDraft(text)
    if (mode === "mid") setChatOpen(true)
    setTimeout(() => { input.current?.focus(); input.current?.scrollIntoView({ block: "nearest" }) }, 50)
  }
  const panelW = mode === "wide" ? 360 : 330
  const floating = mode !== "narrow"
  const side = quiz ? "quiz" : sel ? "agent" : null
  /* le cadrage suit la hauteur la plus grande vue pour cette disposition : la ville ne saute pas pendant la lecture */
  const [bul, setBul] = useState({ mode: "", h: 0 })
  const bulH = bul.mode === mode ? bul.h : mode === "narrow" ? 96 : 100
  const onBulletin = useCallback((h: number) => setBul((p) => (p.mode === mode ? (h > p.h ? { mode, h } : p) : { mode, h: Math.max(h, mode === "narrow" ? 96 : 100) })), [mode])
  const insets = { top: bulH + 24, bottom: 84, left: 16, right: floating && side ? panelW + 28 : 16 }

  const chat = <Chat sample={sample} onSelect={setSel} draft={draft} setDraft={setDraft} inputRef={input} className="h-full" />
  const sidePanel = side === "quiz" ? <Quiz view={view} onClose={() => setQuiz(false)} /> : sel ? (forkById[sel] ? <ForkPanel key={sel} f={forkById[sel]} onClose={() => setSel(null)} onSelect={setSel} onAsk={ask} /> : sel === HALL_ID ? <HallPanel onClose={() => setSel(null)} onSelect={setSel} /> : <AgentPanel key={sel} id={sel} onClose={() => setSel(null)} onSelect={setSel} onAsk={ask} sample={sample} />) : null

  return (
    <TooltipProvider delayDuration={250}>
      <div className={mode === "narrow" ? "flex min-h-full flex-col" : "grid h-full grid-rows-[auto_minmax(0,1fr)]"}>
        <TopBar view={view} setView={setView} sample={sample} setSample={(b) => { setSample(b); if (!b && sel && isSampleId(sel)) setSelRaw(null) }} onQuiz={() => setQuiz((q) => !q)} mode={mode} chatOpen={chatOpen} setChatOpen={setChatOpen} />
        <div className={mode === "wide" ? "grid min-h-0 grid-cols-[360px_minmax(0,1fr)]" : mode === "mid" ? "relative min-h-0" : "flex flex-col"}>
          {mode === "wide" && <aside className="min-h-0 border-r bg-background">{chat}</aside>}
          <main className={"relative min-h-0 overflow-hidden " + (mode === "narrow" ? "h-[min(68svh,560px)] min-h-[440px] border-b" : "h-full")}>
            {view === "city" ? <City sel={sel} onSelect={setSel} sample={sample} insets={insets} compact={mode === "narrow"} playing={playing} /> : <Timeline sel={sel} onSelect={(id) => setSel(id)} sample={sample} insets={{ top: bulH + 28, right: insets.right, bottom: 88 }} />}
            <Bulletin right={floating && side ? panelW + 28 : 12} compact={mode === "narrow"} onHeight={onBulletin} />
            <div className="absolute bottom-3 left-3" style={{ right: floating && side ? panelW + 28 : 12 }}><Player compact={mode === "narrow"} sample={sample} hint={sample && view === "city"} /></div>
            {floating && sidePanel && <div className="absolute top-3 right-3 bottom-3 flex flex-col justify-start" style={{ width: panelW }}>{sidePanel}</div>}
          </main>
          {mode === "mid" && chatOpen && (
            <aside className="absolute inset-y-0 left-0 z-10 w-[360px] max-w-[85vw] border-r bg-background shadow-[8px_0_24px_-16px_var(--shadow)]">
              <Button variant="ghost" size="icon-sm" className="absolute top-3 right-3 z-10" aria-label="Fermer la conversation" onClick={() => setChatOpen(false)}><X /></Button>
              {chat}
            </aside>
          )}
          {mode === "narrow" && (
            <>
              {sidePanel && <div className="p-3 pb-0">{sidePanel}</div>}
              <div className="h-[560px] border-t mt-3">{chat}</div>
            </>
          )}
        </div>
      </div>
    </TooltipProvider>
  )
}

/* Une phrase sur le principal, une sur ce qui vous attend. */
function Bulletin({ right, compact, onHeight }: { right: number; compact: boolean; onHeight: (h: number) => void }) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current!
    const ro = new ResizeObserver(() => onHeight(Math.round(el.offsetHeight)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [onHeight])
  const main = stateAt(byId.main, t)
  const cancelled = t >= CANCEL
  const busy = AGENTS.filter((a) => a.id !== "main" && ["exec", "think", "wait"].includes(stateAt(a, t).k)).length
  const pending = AGENTS.filter((a) => a.parent && a.status === "cancelled")
  const line = cancelled ? "Session interrompue par Ctrl+C" : main.k === "wait" ? "Le principal " + main.label : main.k === "exec" ? "Le principal travaille" : "Le principal réfléchit"
  return (
    <div ref={ref} className="pointer-events-none absolute top-3 left-3 z-[1] flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border bg-card/95 px-3.5 py-2 text-[15px] shadow-[0_1px_2px_var(--shadow)] backdrop-blur" style={{ maxWidth: `calc(100% - ${right + 12}px)` }}>
      <span className="flex min-w-0 items-center gap-2 font-semibold">
        <span className="size-2.5 shrink-0 rounded-full" style={{ background: cancelled ? "var(--alert)" : main.k === "wait" ? "var(--wait)" : main.k === "exec" ? "var(--work)" : "var(--think)" }} />
        <span className="min-w-0">{line}</span>
      </span>
      <span className="text-[14px] text-muted-foreground">
        {cancelled ? <span className="text-[var(--alert)]">{pending.map((a) => a.name).join(", ")} n'a rien remis</span> : <>{busy ? `${busy} agent${busy > 1 ? "s" : ""} au travail · ` : ""}rien ne vous attend</>}
      </span>
      <Health t={t} compact={compact} />
    </div>
  )
}

/* Santé en un coup d'œil : la même chose que la ville montre en hauteur et en jardins. Couleur seulement si ça se gâte. */
function Health({ t, compact }: { t: number; compact: boolean }) {
  const h = healthAt(t)
  const recovered = h.errs.filter((c) => byId[c.a].cells.some((d) => d.s > c.e)).length
  const tone = h.level === "alert" ? "text-[var(--alert)]" : h.level === "watch" ? "text-[var(--work)]" : ""
  return (
    <span className="flex basis-full flex-wrap items-center gap-x-3 gap-y-0.5 border-t pt-1.5 text-[13px] text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0">
      <span className={"flex items-center gap-1 " + tone}><Building2 />{h.over
        ? compact ? `contexte : pic ${pct(h.ctx)}` : `contexte : pic à ${pct(h.ctx)}${h.heavy ? ` (${h.heavy.name})` : ""}`
        : compact ? `contexte ≤ ${pct(h.ctx)}` : `contexte : ${h.level === "ok" ? "large marge" : "à surveiller"}, ${pct(h.ctx)} au plus${h.heavy && h.ctx > 0 ? ` (${h.heavy.name})` : ""}`}</span>
      <span className="flex items-center gap-1"><Sprout />{h.names} noms{compact ? "" : h.over ? " définis en tout" : " dans les jardins"}</span>
      {h.errs.length > 0 && <span className="flex items-center gap-1"><Bug />{h.errs.length} erreur{h.errs.length > 1 ? "s" : ""}{compact ? "" : " Python"}{recovered === h.errs.length && !compact ? ", travail poursuivi" : ""}</span>}
    </span>
  )
}

function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
      <path d="M16 3 28 10 16 17 4 10Z" fill="var(--roof-t)" />
      <path d="M4 10 16 17v12L4 22Z" fill="var(--ground-l)" />
      <path d="M28 10 16 17v12l12-7Z" fill="var(--ground-r)" />
      <path d="M8 15.5 12 17.8V22L8 19.7Z" fill="var(--win-on)" />
    </svg>
  )
}

function TopBar({ view, setView, sample, setSample, onQuiz, mode, chatOpen, setChatOpen }: { view: "city" | "tl"; setView: (v: "city" | "tl") => void; sample: boolean; setSample: (b: boolean) => void; onQuiz: () => void; mode: Mode; chatOpen: boolean; setChatOpen: (b: boolean) => void }) {
  const date = new Date(SESSION.date + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "long" })
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background px-4 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <Logo />
        <h1 className="text-[18px] font-bold tracking-[-0.01em]">Octave</h1>
        <span className="truncate text-[14px] text-muted-foreground">session du {date}</span>
      </div>
      <div className="ml-auto flex items-center gap-1.5">
        {mode === "mid" && (
          <Button variant={chatOpen ? "secondary" : "ghost"} onClick={() => setChatOpen(!chatOpen)}><MessagesSquare />Conversation</Button>
        )}
        <ToggleGroup type="single" variant="outline" value={view} onValueChange={(v) => v && setView(v as "city" | "tl")} aria-label="Vue">
          <ToggleGroupItem value="city" className="px-3"><MapIcon />Ville</ToggleGroupItem>
          <ToggleGroupItem value="tl" className="px-3"><ChartGantt />{mode === "narrow" ? "Chrono" : "Chronologie"}</ToggleGroupItem>
        </ToggleGroup>
        <Tooltip>
          <TooltipTrigger asChild>
            <Toggle variant="outline" pressed={sample} onPressedChange={setSample} aria-label="Couche d'exemple" className={sample ? "border-dashed border-[var(--sample)] bg-[var(--sample-soft)] text-[var(--sample)] data-[state=on]:bg-[var(--sample-soft)] data-[state=on]:text-[var(--sample)]" : ""}>
              <FlaskConical />{mode !== "narrow" && "Exemple"}
            </Toggle>
          </TooltipTrigger>
          <TooltipContent className="max-w-[260px]">Couche d'exemple, en violet pointillé : ce que ce journal ne contient pas (branches, halle, messages). Repères violets sur la barre de lecture.</TooltipContent>
        </Tooltip>
        <HoverCard openDelay={150}>
          <HoverCardTrigger asChild><Button variant="ghost" size="icon" aria-label="Lire la ville"><Info /></Button></HoverCardTrigger>
          <HoverCardContent align="end" className="w-80 text-[14px] leading-6">
            <p className="mb-2 font-semibold">Lire la ville</p>
            <ul className="space-y-1">
              <li><b className="text-[var(--work)]">Fenêtres allumées</b> : l'agent exécute du code.</li>
              <li><b className="text-[var(--think)]">Bulle</b> : il attend la réponse du modèle.</li>
              <li><b className="text-[var(--wait)]">Assis, sablier, pointillés</b> : il attend ceux qu'il a lancés.</li>
              <li><b className="text-[var(--done)]">Drapeau</b> : il a remis son travail.</li>
              <li><b className="text-[var(--alert)]">Pastille rouge</b> : interrompu, ou erreur.</li>
            </ul>
            <p className="mt-3 mb-1 font-semibold">Plan</p>
            <ul className="space-y-1">
              <li><b>Route</b> : un lancement. Elle va de l'agent qui lance à celui qu'il lance ; deux agents sans route entre eux ne se sont pas lancés l'un l'autre. Les routes ne se croisent pas.</li>
              <li><b>+N sur une étiquette</b> : N sous-agents lancés alors qu'il n'y avait plus de place pour une route autour de leur parent. Survolez pour les noms.</li>
            </ul>
            <p className="mt-3 mb-1 font-semibold">Santé</p>
            <ul className="space-y-1">
              <li><b>Étages</b> : le contexte grandit, le bâtiment monte. Un étage ≈ {FLOOR_TOK.toLocaleString("fr-FR")} jetons, estimation basse tirée du journal.</li>
              <li><b className="text-[var(--sample)]">Niveau violet</b> : le bâtiment se remplit depuis le sol jusqu'à la part du contexte relue depuis le cache au dernier appel ; le chiffre est sur l'arête avant. Au-dessus de la ligne, ce qui est neuf. Modèle d'exemple : le journal du 8 décembre ne garde pas l'usage. Cliquez un bâtiment pour le détail.</li>
              <li><b className="text-[var(--leaf-2)]">Jardin</b> : une plante par nom défini (rond : variable, pointu : fonction ou classe). Carré plein, puis fleurs.</li>
              <li><b className="text-[var(--sample)]">Halle</b> : un étal par espace partagé. La pile de cagettes monte avec sa taille, jusqu'au cadre pointillé (1 Mio). Agent sélectionné : trait plein = écriture, tirets = ajout, pointillés = lecture.</li>
              <li><b className="text-[var(--sample)]">Annexe et pont</b> : une branche (fork), bâtie à côté de l'agent qui l'a lancée (dans Octave, toujours le principal) et reliée à lui par un pont. Le pont est à la hauteur du repère d'où elle part : dessous, la conversation copiée au départ, relue en cache dès son premier appel ; au-dessus, ses propres étages. Un clic ouvre sa fiche. Boutures : la copie de ses variables. Seule sa remise revient, par le pont.</li>
              <li className="text-muted-foreground">Halle et annexes sont en exemple seulement : ces fonctions sont arrivées le 10 décembre, après cette session, et le journal ne garde ni l'usage du cache ni les dépôts.</li>
            </ul>
            <p className="mt-2 text-muted-foreground">Rejoue le journal réel du {date}. Une route par lancement, posée dans l'ordre des délégations. « Attend », rôles et bâtiments sont déduits ; le <span className="text-[var(--sample)]">violet pointillé</span> est un exemple, absent du journal.</p>
          </HoverCardContent>
        </HoverCard>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="Options"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem onSelect={onQuiz}>Test des cinq questions</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}

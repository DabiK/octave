import { useState } from "react"
import { Building2, Coins, DatabaseZap, ChevronDown, FileCode, MessageSquare, Sprout, X } from "lucide-react"
import { cacheAt, type CacheState, BUILDING_NAME, DISPLAY, FLOOR_TOK, KIND_COLOR, ROLE_NAME, EXAMPLE, MESSAGES, SPACES, WINDOW, WINDOW_SOURCE, byId, contextAt, costAt, dur, fmt, floorsAt, gardenSummary, handin, harvested, holderName, messagesAt, missionLine, pct, RIGHT_NAME, rightLive, spaceAt, stateAt, tok, type Agent, type AgentState, type Kind } from "./data"
import { useT } from "./store"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { AgentChip } from "./ui-bits"
import { StateGlyph } from "./city/City"

const SOFT: Record<Kind, string> = { future: "var(--muted)", exec: "var(--work-soft)", think: "var(--think-soft)", wait: "var(--wait-soft)", done: "var(--done-soft)", bad: "var(--alert-soft)" }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function askText(a: Agent, s: AgentState) {
  if (a.id === "main") return "Où en es-tu, et qu'attends-tu encore de tes agents ?"
  if (s.k === "done") return `À propos de ${a.name} : résume sa remise, et dis-moi ce qu'il reste à faire.`
  return `À propos de ${a.name} : où en est-il, et faut-il l'arrêter ?`
}

export function AgentPanel({ id, onClose, onSelect, onAsk, sample }: { id: string; onClose: () => void; onSelect: (id: string) => void; onAsk: (text: string) => void; sample: boolean }) {
  const t = useT()
  const a = byId[id]
  if (!a) return null
  const s = stateAt(a, t)
  const parent = a.parent ? byId[a.parent] : null
  const cost = costAt(a, t)
  return (
    <div className="flex max-h-full min-h-0 flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-[0_8px_24px_-12px_var(--shadow)]">
      <div className="flex items-start gap-3 p-4 pb-3">
        <AgentChip a={a} size="lg" tone={SOFT[s.k]} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[22px] leading-7 font-bold tracking-[-0.01em]">{a.name}</h2>
          <Tooltip>
            <TooltipTrigger asChild>
              <p className="w-fit cursor-default text-[14px] text-muted-foreground">
                {a.id === "main" ? "le principal, à qui vous parlez" : `${a.kind === "fork" ? "branche · ouverte" : ROLE_NAME[a.role].toLowerCase() + " · lancé"} par ${parent?.name}`}
              </p>
            </TooltipTrigger>
            <TooltipContent side="bottom">{a.id === "main" ? "Il occupe la mairie : les routes de ses sous-agents en partent." : a.kind === "fork" ? "Une annexe reliée à son parent par un pont." : `Rôle et bâtiment (${BUILDING_NAME[a.role]}) déduits du nom de l'agent.`}</TooltipContent>
          </Tooltip>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Fermer la fiche" onClick={onClose}><X /></Button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        {s.k === "future" ? (
          <p className="rounded-xl bg-muted p-3 text-[15px] text-muted-foreground">Pas encore lancé à ce moment de la session. Il démarre à {fmt(a.start)}.</p>
        ) : (
          <>
            <Now a={a} s={s} t={t} onSelect={onSelect} />
            <Steps a={a} s={s} t={t} />
            <Ribbon a={a} t={t} />
            {a.kind === "fork" && <p className="rounded-xl border p-3 text-[15px]">Ouverte à {fmt(a.start)}{a.base && <> depuis le repère « {a.base} »</>}.</p>}
            <Memory a={a} t={t} />
            <CacheTile c={cacheAt(a, t, sample)} />
            {cost && <Tile icon={<Coins />} title="Coût des appels terminés"
              value={cost.total.toLocaleString("fr-FR", { style: "currency", currency: "USD", minimumFractionDigits: 3, maximumFractionDigits: 6 })}
              sub={cost.totalFromProvider ? "facturé" : "estimation (Pi)"}
              tip="Somme cumulée des coûts journalisés pour les appels terminés à cet instant." />}
            {(sample || !EXAMPLE.spaces) && <Shared id={a.id} t={t} />}
            {a.id === "main" && <Team a={a} t={t} onSelect={onSelect} />}
            <Mission a={a} />
            {a.teamBrief !== undefined && <details className="rounded-xl border p-3 text-[14px]"><summary className="cursor-pointer font-semibold">Consigne d’équipe</summary><p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{a.teamBrief}</p></details>}
            {s.k === "done" && <Handin a={a} />}
            <Button size="lg" variant="secondary" className="h-auto min-h-10 w-full justify-start py-2 text-left whitespace-normal" onClick={() => onAsk(askText(a, s))}>
              <MessageSquare /> {a.id === "main" ? "Demander au principal où il en est" : `Demander au principal à propos de ${a.name}`}
            </Button>
            <Details a={a} t={t} sample={sample} />
          </>
        )}
      </div>
    </div>
  )
}

/* Droits sur les espaces partagés : accordés au lancement, retirés quand l'agent s'arrête. */
export function Shared({ id, t }: { id: string; t: number }) {
  const rows = SPACES.flatMap((sp) => { const r = sp.rights[id]; return r ? [{ sp, r }] : [] })
  if (!rows.length) return null
  const live = rightLive(id, t)
  return (
    <div className={"rounded-xl border p-3 text-[15px]" + (EXAMPLE.spaces ? " border-dashed border-[var(--sample)]" : "")}>
      <div className="mb-1 font-semibold">Espaces partagés {EXAMPLE.spaces && <span className="font-normal text-[var(--sample)]">exemple</span>}</div>
      <ul className="space-y-0.5">
        {rows.map(({ sp, r }) => (
          <li key={sp.name} className="flex items-baseline gap-2">
            <span className="font-mono">{sp.name}</span>
            <span className="text-muted-foreground">{RIGHT_NAME[r]}</span>
            <span className="ml-auto text-muted-foreground tabular-nums">v{spaceAt(sp, t).version}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-[13px] text-muted-foreground">{live ? "Droits en cours, accordés au lancement." : "Droits retirés : l'agent s'est arrêté."}</p>
    </div>
  )
}

function Now({ a, s, t, onSelect }: { a: Agent; s: AgentState; t: number; onSelect: (id: string) => void }) {
  const line = s.k === "done" ? "A remis son travail" : s.k === "bad" ? (a.status === "cancelled" ? "Interrompu par Ctrl+C" : "A échoué") : s.k === "wait" ? "Attend" : cap(s.label)
  const sub = s.k === "done" ? `à ${fmt(s.since)}` : s.k === "bad" ? `après ${dur((a.end ?? t) - a.start)} de travail, sans remise` : `depuis ${dur(t - s.since)}`
  return (
    <div className="rounded-xl p-3" style={{ background: SOFT[s.k] }}>
      <div className="flex items-center gap-2 text-[17px] leading-6 font-semibold">
        <StateGlyph s={s} className="size-4" />
        <span className="min-w-0 truncate">{line}</span>
      </div>
      {s.k === "wait" && s.awaited && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {s.awaited.map((k) => (
            <button key={k.id} type="button" onClick={() => onSelect(k.id)} className="flex items-center gap-1.5 rounded-full border bg-card py-0.5 pr-2.5 pl-0.5 text-[14px] font-semibold hover:bg-muted">
              <AgentChip a={k} size="sm" tone="var(--muted)" />{k.name}
            </button>
          ))}
        </div>
      )}
      <p className="mt-1 text-[14px] text-muted-foreground">{sub}</p>
    </div>
  )
}

/* Cycle de vie : on ne connaît pas d'avancement en pourcentage, seulement ces trois étapes. */
function Steps({ a, s, t }: { a: Agent; s: AgentState; t: number }) {
  const ended = a.end != null && a.end <= t
  const steps = [
    { name: a.id === "main" ? "Demande reçue" : "Mission reçue", sub: "à " + fmt(a.start), on: true, c: "var(--foreground)" },
    { name: "Au travail", sub: dur(Math.min(t, a.end ?? t) - a.start), on: true, c: ended ? "var(--foreground)" : KIND_COLOR[s.k] },
    { name: ended ? (s.k === "done" ? "Remis" : "Interrompu") : a.id === "main" ? "Réponse" : "Remise", sub: ended ? "à " + fmt(a.end as number) : "pas encore", on: ended, c: s.k === "bad" ? "var(--alert)" : "var(--done)" },
  ]
  return (
    <ol className="grid grid-cols-3 gap-2">
      {steps.map((st, i) => (
        <li key={i} className="min-w-0">
          <div className="mb-1.5 h-1.5 rounded-full" style={{ background: st.on ? st.c : "var(--muted)" }} />
          <div className={"truncate text-[14px] font-semibold " + (st.on ? "" : "text-muted-foreground")}>{st.name}</div>
          <div className="truncate text-[13px] text-muted-foreground">{st.sub}</div>
        </li>
      ))}
    </ol>
  )
}

/* Le travail fait, en un coup d'œil : une bande par action, de son lancement à maintenant. */
function Ribbon({ a, t }: { a: Agent; t: number }) {
  const until = Math.min(t, a.end ?? t)
  const span = Math.max(1, until - a.start)
  const cells = a.cells.filter((c) => c.s <= t)
  const live = (c: { s: number; e: number }) => a.kids.some((k) => byId[k].start < Math.min(c.e, t) && (byId[k].end ?? Infinity) > c.s)
  return (
    <div>
      <div className="relative h-6 overflow-hidden rounded-md bg-muted">
        {cells.map((c) => {
          const l = ((c.s - a.start) / span) * 100, w = Math.max(0.8, ((Math.min(c.e, until) - c.s) / span) * 100)
          return <div key={c.id} className="absolute inset-y-1 rounded-[3px]" style={{ left: l + "%", width: w + "%", background: c.err && c.e <= t ? "var(--alert)" : live(c) ? "var(--wait)" : "var(--work)", opacity: live(c) ? 0.45 : 0.85 }} />
        })}
      </div>
      <p className="mt-1 text-[13px] text-muted-foreground">{cells.length} action{cells.length > 1 ? "s" : ""} en {dur(until - a.start)}</p>
    </div>
  )
}

/* Mémoire : ce que la ville montre en hauteur (contexte) et en jardin (noms définis), en chiffres. */
function Memory({ a, t }: { a: Agent; t: number }) {
  const { tokens: c, estimated } = contextAt(a, t), { names } = gardenSummary(a, t)
  const nf = names.filter((n) => n.k === "f").length, gone = harvested(a, t)
  const floors = estimated && !WINDOW_SOURCE ? c / FLOOR_TOK : floorsAt(a, t)
  const windowLabel = WINDOW_SOURCE === "catalogue" ? " (catalogue Pi)" : WINDOW_SOURCE === "journal" ? " (journal)" : ""
  const source = estimated
    ? `Estimation : mission, code envoyé et sorties telles que le modèle les voit (aperçu limité à ${DISPLAY.toLocaleString("fr-FR")} caractères par cellule), divisés par 4. Le journal ne garde ni le prompt système, ni les outils, ni la réflexion du modèle.`
    : "Contexte du dernier appel commencé : jetons d’entrée, lus en cache et écrits en cache."
  return (
    <div className="grid grid-cols-2 gap-2">
      <Tile icon={<Building2 />} title="Contexte" value={(estimated ? "≈ " : "") + tok(c) + " jetons"} sub={`${estimated ? "estimation · " : ""}${pct(c)} de la fenêtre`}
        tip={`${source} Un étage ${estimated ? "≈ " : "= "}${FLOOR_TOK.toLocaleString("fr-FR")} jetons (ici ${floors.toFixed(1).replace(".", ",")}) ; la fenêtre du modèle compte ${WINDOW.toLocaleString("fr-FR")} jetons${windowLabel}.`}>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-[var(--done)]" style={{ width: Math.max(1.5, (c / WINDOW) * 100) + "%" }} /></div>
      </Tile>
      <Tile icon={<Sprout />} title="Jardin" value={`${names.length} nom${names.length > 1 ? "s" : ""}`} sub={gone ? "récolté : Python fermé à la remise" : nf ? `dont ${nf} fonction${nf > 1 ? "s" : ""}` : "des variables"}
        tip={gone && a.variables !== undefined ? "Noms définis dans les cellules réussies et présents dans le relevé final du worker. La liste est dans Détails, onglet Jardin." : "Noms définis par les cellules réussies, lus dans le code envoyé. C'est une déduction : l'interpréteur n'est pas interrogé, et un nom supprimé ensuite resterait compté. " + (gone ? "Le Python d'un agent lancé est fermé à sa remise : ces noms n'existent plus. " : "") + "La liste est dans Détails, onglet Jardin."} />
    </div>
  )
}
export function Tile({ icon, title, value, sub, tip, children }: { icon: React.ReactNode; title: string; value: string; sub: string; tip: string; children?: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div tabIndex={0} className="cursor-default rounded-xl border p-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground [&_svg]:size-3.5">{icon}{title}</p>
          <p className="mt-0.5 text-[16px] font-semibold tabular-nums">{value}</p>
          <p className="text-[13px] text-muted-foreground">{sub}</p>
          {children}
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-[280px]">{tip}</TooltipContent>
    </Tooltip>
  )
}

function Team({ a, t, onSelect }: { a: Agent; t: number; onSelect: (id: string) => void }) {
  const kids = a.kids.map((k) => byId[k]).filter((k) => k.start <= t).sort((x, y) => x.start - y.start)
  if (!kids.length) return null
  return (
    <section>
      <h3 className="mb-1.5 text-[14px] font-semibold text-muted-foreground">Ses agents, dans l'ordre de lancement</h3>
      <div className="flex flex-col">
        {kids.map((k) => {
          const ks = stateAt(k, t)
          return (
            <button key={k.id} type="button" onClick={() => onSelect(k.id)} className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[15px] hover:bg-muted">
              <AgentChip a={k} size="sm" />
              <span className="font-semibold">{k.name}</span>
              <span className="ml-auto flex items-center gap-1.5 text-[13px] text-muted-foreground">{ks.k === "done" ? "a remis" : ks.k === "bad" ? "interrompu" : ks.k === "wait" ? "attend" : "au travail"}<StateGlyph s={ks} className="size-3.5" /></span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

function Mission({ a }: { a: Agent }) {
  const [open, setOpen] = useState(false)
  const line = missionLine(a)
  const long = a.objective.length > line.length + 20
  return (
    <section>
      <h3 className="mb-1 text-[14px] font-semibold text-muted-foreground">{a.id === "main" ? "Votre demande" : "Sa mission"}</h3>
      <Collapsible open={open} onOpenChange={setOpen}>
        {!open && <p className="line-clamp-3 text-[15px] leading-6">{line}</p>}
        <CollapsibleContent>
          <p className="text-[15px] leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">{a.objective}</p>
        </CollapsibleContent>
        {long && (
          <CollapsibleTrigger asChild>
            <Button variant="link" className="h-auto px-0 py-1 text-[14px]">{open ? "Réduire" : "Lire toute la mission"}</Button>
          </CollapsibleTrigger>
        )}
      </Collapsible>
    </section>
  )
}

function Handin({ a }: { a: Agent }) {
  const [open, setOpen] = useState(false)
  const h = handin(a)
  return (
    <section>
      <h3 className="mb-1 text-[14px] font-semibold text-muted-foreground">Sa remise</h3>
      {h.verdict && <Badge className="mb-1.5 bg-[var(--done-soft)] text-[var(--done)]">{h.verdict}</Badge>}
      {h.isFiles ? (
        <div className="flex flex-wrap gap-1.5">
          {a.files.map((f) => <span key={f} className="flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 font-mono text-[13px]"><FileCode className="size-3.5" />{f.split("/").pop()}</span>)}
          <span className="text-[13px] text-muted-foreground">déclarés par l'agent</span>
        </div>
      ) : (
        <p className={"text-[15px] leading-6 [overflow-wrap:anywhere] " + (open ? "" : "line-clamp-3")}>{h.summary}</p>
      )}
      {(h.rest || (!h.isFiles && h.summary.length > 160)) && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleContent><p className="mt-1 text-[14px] leading-6 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{h.rest}</p></CollapsibleContent>
          <CollapsibleTrigger asChild><Button variant="link" className="h-auto px-0 py-1 text-[14px]">{open ? "Réduire" : "Lire toute la remise"}</Button></CollapsibleTrigger>
        </Collapsible>
      )}
    </section>
  )
}

function Details({ a, t, sample }: { a: Agent; t: number; sample: boolean }) {
  const [open, setOpen] = useState(false)
  const cells = a.cells.filter((c) => c.s <= t)
  const calls = a.calls.filter((c) => c.s <= t)
  const errs = cells.filter((c) => c.err && c.e <= t).length
  const { names: garden, other } = gardenSummary(a, t)
  const msgs = messagesAt(MESSAGES, t, a.id).filter((m) => sample || !m.sample)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-xl border">
      <CollapsibleTrigger className="flex w-full items-center justify-between px-3 py-2.5 text-[15px] font-semibold">
        Détails
        <ChevronDown className={"size-4 transition-transform " + (open ? "rotate-180" : "")} />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-3 pb-3">
        <Tabs defaultValue="act">
          <TabsList className="w-full">
            <TabsTrigger value="act">Actions</TabsTrigger>
            <TabsTrigger value="msg">Messages</TabsTrigger>
            <TabsTrigger value="gdn">Jardin</TabsTrigger>
            <TabsTrigger value="data">Données</TabsTrigger>
          </TabsList>
          <TabsContent value="act" className="mt-2">
            <ul className="max-h-64 space-y-0.5 overflow-y-auto">
              {[...cells].reverse().map((c) => <CellRow key={c.id} c={c} t={t} />)}
            </ul>
          </TabsContent>
          <TabsContent value="msg" className="mt-2 text-[14px]">
            {msgs.length ? (
              <ul className="space-y-2">{msgs.map((m) => (
                <li key={m.sample ? m.t : m.seq} className={"rounded-lg border p-2" + (m.sample ? " border-dashed border-[var(--sample)]" : "")}>
                  <span className="font-semibold">{holderName(m.from)} → {holderName(m.to)}</span>
                  {m.sample ? <span className="text-[var(--sample)]"> exemple</span> : <span className="block text-[13px] text-muted-foreground">Envoyé à {fmt(m.t)}{m.delivered !== null && m.delivered <= t ? ` · livré à ${fmt(m.delivered)}` : " · en attente de livraison"}</span>}
                  <p className="mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</p>
                </li>
              ))}</ul>
            ) : (
              <p className="text-muted-foreground">{EXAMPLE.messages ? "Le journal ne garde pas encore les messages entre agents. Activez la couche d'exemple pour voir à quoi ils ressembleraient." : "Aucun message à cet instant."}</p>
            )}
          </TabsContent>
          <TabsContent value="gdn" className="mt-2 text-[14px]">
            {garden.length ? (
              <>
                <ul className="flex max-h-48 flex-wrap gap-1 overflow-y-auto">
                  {garden.map((n) => <li key={n.n} className="flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[13px]"><span className={"size-2 " + (n.k === "f" ? "rotate-45 rounded-[1px] bg-[var(--leaf-2)]" : "rounded-full bg-[var(--leaf)]")} />{n.n}</li>)}
                </ul>
                <p className="mt-2 text-[13px] text-muted-foreground">Rond : variable. Losange : fonction ou classe. {harvested(a, t) && a.variables !== undefined ? "Noms retrouvés dans le relevé final." : "Lu dans le code, pas dans l’interpréteur."}</p>
              </>
            ) : (
              <p className="text-muted-foreground">Aucun nom défini pour l'instant.</p>
            )}
            {other > 0 && <p className="mt-2 text-[13px] text-muted-foreground">+ {other} autres noms : modules, outils du harnais</p>}
            {harvested(a, t) && a.variablesUnavailable && <p className="mt-2 text-[13px] text-muted-foreground">Relevé des variables indisponible.</p>}
          </TabsContent>
          <TabsContent value="data" className="mt-2">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[14px]">
              <dt className="text-muted-foreground">Modèle</dt><dd className="truncate">{a.model ?? "—"}</dd>
              <dt className="text-muted-foreground">Actions</dt><dd>{cells.length}</dd>
              <dt className="text-muted-foreground">Appels modèle</dt><dd>{calls.length}</dd>
              <dt className="text-muted-foreground">Erreurs Python</dt><dd>{errs}</dd>
              <dt className="text-muted-foreground">Identifiant</dt><dd className="font-mono text-[13px]">{a.id}</dd>
              <dt className="text-muted-foreground">Valeurs</dt><dd className="text-muted-foreground">non journalisées</dd>
            </dl>
          </TabsContent>
        </Tabs>
      </CollapsibleContent>
    </Collapsible>
  )
}

function CellRow({ c, t }: { c: { id: string; s: number; e: number; label: string; code: string; err: boolean; status: string }; t: number }) {
  const [open, setOpen] = useState(false)
  const running = c.e > t
  return (
    <li>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[14px] hover:bg-muted">
          <span className="w-10 shrink-0 text-[13px] text-muted-foreground tabular-nums">{fmt(c.s)}</span>
          <span className="size-2 shrink-0 rounded-full" style={{ background: c.err && !running ? "var(--alert)" : running ? "var(--work)" : "var(--border)" }} />
          <span className="min-w-0 flex-1 truncate">{c.label}</span>
          {running && <span className="text-[13px] text-[var(--work)]">en cours</span>}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <pre className="mt-1 mb-2 max-h-48 overflow-auto rounded-md bg-muted p-2 font-mono text-[13px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">{c.code}</pre>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/* Cache : la part du dernier appel relue depuis le cache du fournisseur. Modèle d'exemple tant que le journal ne garde pas l'usage. */
export const HATCH_BG = "repeating-linear-gradient(135deg, var(--sample) 0 2px, var(--sample-soft) 2px 6px)"
export function CacheTile({ c, fork }: { c?: CacheState; fork?: boolean }) {
  if (!c)
    return <Tile icon={<DatabaseZap />} title="Cache" value="non mesuré" sub="le journal ne garde pas l'usage des appels"
      tip={EXAMPLE.cache ? "Activez la couche Exemple pour voir le modèle d’estimation." : "Le journal ne donne pas les compteurs d’usage de cet appel."} />
  const p = Math.round(c.share * 100)
  return (
    <Tile icon={<DatabaseZap />} title={c.sample ? "Cache · exemple" : "Cache"} value={c.calls ? `${p} % relu au dernier appel` : "pas encore d'appel"}
      sub={c.calls ? c.sample ? `≈ ${tok(c.cached)} sur ≈ ${tok(c.total)} jetons` : `${c.cached.toLocaleString("fr-FR")} sur ${c.total.toLocaleString("fr-FR")} jetons` : c.sample ? fork ? "le premier relira la copie héritée" : "le premier appel part à froid" : "part lue en cache"}
      tip={!c.sample ? "Part du contexte du dernier appel commencé lue en cache, calculée avec les compteurs journalisés." : (fork ? "Une branche garde la session fournisseur de son parent : dès son premier appel, la conversation copiée est relue depuis le cache. " : "") + "Modèle d'exemple : à chaque appel, tout ce qui avait déjà été envoyé est relu depuis le cache ; seul l'ajout depuis l'appel précédent est neuf. Prompt système et outils non comptés, expiration du cache ignorée. Dans la ville, la part hachurée de chaque bâtiment est cette part relue."}>
      <div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full" style={{ width: p + "%", background: c.sample ? HATCH_BG : "var(--think)" }} />
        <div className="h-full bg-[var(--done)]" style={{ width: (c.calls ? 100 - p : 0) + "%" }} />
      </div>
    </Tile>
  )
}

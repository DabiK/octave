import { GitBranch, Building2, Sprout, MessageSquare, Store, X } from "lucide-react"
import { EXAMPLE, SPACES, SPACE_LIMIT, RIGHT_NAME, byId, dur, fmt, forkCacheAt, forkCtx, forkState, gardenAt, holderEnd, holderName, holderStart, inheritedAt, rightLive, spaceAt, tok, pct, HALL_START, FLOOR_TOK, type SampleFork, type Right } from "./data"
import { useT } from "./store"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { AgentChip } from "./ui-bits"
import { StateGlyph } from "./city/City"
import { CacheTile, Shared, Tile } from "./AgentPanel"

/* Fiche des branches d'exemple et fiche de la halle. */

const Shell = ({ icon, title, sub, onClose, children, sample }: { sample: boolean; icon: React.ReactNode; title: string; sub: string; onClose: () => void; children: React.ReactNode }) => (
  <div className="flex max-h-full min-h-0 flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-[0_8px_24px_-12px_var(--shadow)]">
    <div className="flex items-start gap-3 p-4 pb-3">
      <span className={"grid size-11 shrink-0 place-items-center rounded-xl border [&_svg]:size-5 " + (sample ? "border-dashed border-[var(--sample)] bg-[var(--sample-soft)] text-[var(--sample)]" : "bg-[var(--done-soft)] text-[var(--done)]")}>{icon}</span>
      <div className="min-w-0 flex-1">
        <h2 className="flex items-center gap-2 truncate text-[22px] leading-7 font-bold tracking-[-0.01em]">{title}{sample && <Badge variant="outline" className="border-dashed border-[var(--sample)] text-[var(--sample)]">exemple</Badge>}</h2>
        <p className="text-[14px] text-muted-foreground">{sub}</p>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label="Fermer la fiche" onClick={onClose}><X /></Button>
    </div>
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">{children}</div>
  </div>
)

/* un détenteur de droit : agent réel ou branche, cliquable */
function Holder({ id, onSelect }: { id: string; onSelect: (id: string) => void }) {
  const a = byId[id]
  return (
    <button type="button" onClick={() => onSelect(id)} className={"flex min-w-0 items-center gap-1.5 rounded-full border bg-card py-0.5 pr-2.5 pl-0.5 text-[14px] font-semibold hover:bg-muted " + (a ? "" : "border-dashed border-[var(--sample)]")}>
      {a ? <AgentChip a={a} size="sm" tone="var(--muted)" /> : <span className="grid size-6 place-items-center rounded-md text-[var(--sample)] [&_svg]:size-3.5"><GitBranch /></span>}
      <span className="truncate">{holderName(id)}</span>
    </button>
  )
}

export function ForkPanel({ f, onClose, onSelect, onAsk }: { f: SampleFork; onClose: () => void; onSelect: (id: string) => void; onAsk: (text: string) => void }) {
  const t = useT()
  const parent = byId[f.parent]
  const s = forkState(f, t), inh = inheritedAt(f), context = inh + forkCtx(f, t) * FLOOR_TOK
  const copied = gardenAt(parent, f.baseTime), own = f.names.filter((_n, j) => f.start + ((j + 1) * (f.end - f.start)) / (f.names.length + 1) <= t)
  const done = t >= f.end
  return (
    <Shell sample icon={<GitBranch />} title={f.name} sub={`branche · ouverte par ${parent.name}`} onClose={onClose}>
      {t < f.start ? (
        <p className="rounded-xl bg-muted p-3 text-[15px] text-muted-foreground">Pas encore ouverte à ce moment de la session. Elle part à {fmt(f.start)}{f.at ? `, depuis le repère « ${f.at} »` : ""}.</p>
      ) : (
        <>
          <div className="rounded-xl p-3" style={{ background: done ? "var(--done-soft)" : "var(--sample-soft)" }}>
            <div className="flex items-center gap-2 text-[17px] leading-6 font-semibold"><StateGlyph s={s} className="size-4" />{done ? "A remis son travail" : "Au travail"}</div>
            <p className="mt-1 text-[14px] text-muted-foreground">{done ? `à ${fmt(f.end)}, après ${dur(f.end - f.start)}` : `depuis ${dur(t - f.start)}`}</p>
          </div>

          <section className="rounded-xl border p-3 text-[15px]">
            <h3 className="mb-1 text-[14px] font-semibold text-muted-foreground">D'où elle part</h3>
            <p>{f.at ? <>Du repère « {f.at} », posé par le principal à {fmt(f.baseTime)}.</> : <>De l'instant présent du principal, à {fmt(f.start)}.</>} Elle a reçu une copie de sa conversation (≈ {tok(inh)} jetons) et de ses variables ({copied.length} noms). Le pont la relie à lui, à la hauteur de ce repère.</p>
            <div className="mt-2 flex flex-wrap gap-1.5"><Holder id={parent.id} onSelect={onSelect} /></div>
          </section>

          <div className="grid grid-cols-2 gap-2">
            <Tile icon={<Building2 />} title="Contexte" value={"≈ " + tok(context) + " jetons"} sub={`dont ≈ ${tok(inh)} copiés · ${pct(context)}`}
              tip="Sous le pont, la conversation copiée au départ ; au-dessus, ce que la branche a ajouté. Estimation d'exemple, comme pour les agents réels (caractères ÷ 4)." />
            <Tile icon={<Sprout />} title="Jardin" value={`${copied.length + own.length} noms`} sub={done ? "récolté : Python fermé à la remise" : `${copied.length} copiés, ${own.length} à elle`}
              tip={`Boutures : la copie des variables du principal au départ (${copied.length}). Puis ses propres noms : ${f.names.join(", ")}. Ils disparaissent à la remise : seule la remise revient.`} />
          </div>
          <CacheTile c={forkCacheAt(f, t, true)} fork />
          <Shared id={f.id} t={t} />

          {done && (
            <section className="rounded-xl border p-3 text-[15px]">
              <h3 className="mb-1 text-[14px] font-semibold text-muted-foreground">Sa remise</h3>
              <p>{f.text}</p>
              <p className="mt-1 text-[13px] text-muted-foreground">Seule la remise revient au principal, par le pont. Ses variables restent ici et sont fermées avec son Python.</p>
            </section>
          )}
          <Button size="lg" variant="secondary" className="h-auto min-h-10 w-full justify-start py-2 text-left whitespace-normal" onClick={() => onAsk(`À propos de la branche ${f.name} : ${done ? "que retiens-tu de sa remise ?" : "faut-il la garder ouverte ?"}`)}>
            <MessageSquare /> Demander au principal à propos de {f.name}
          </Button>
        </>
      )}
      <p className="text-[13px] text-muted-foreground">Exemple : le journal actuel ne distingue pas une branche d'un sous-agent, et ne garde ni repère, ni usage, ni droits.</p>
    </Shell>
  )
}

const RIGHT_ORDER: Right[] = ["write", "append", "read"]
const kio = (b: number) => Math.round(b / 1024).toLocaleString("fr-FR")

const formatBytes = (bytes: number | undefined) => bytes === undefined ? "taille non journalisée" : EXAMPLE.spaces ? `${kio(bytes)} Kio` : `${bytes.toLocaleString("fr-FR")} octets`

export function HallPanel({ onClose, onSelect }: { onClose: () => void; onSelect: (id: string) => void }) {
  const t = useT()
  return (
    <Shell sample={EXAMPLE.spaces} icon={<Store />} title="Halle" sub="espaces partagés de la session" onClose={onClose}>
      <p className="text-[15px]">Les espaces appartiennent à la session, pas à un agent. Chaque agent reçoit ses droits à son lancement (lecture, ajout ou écriture), et les perd quand il s'arrête. Limite : {kio(SPACE_LIMIT)} Kio par espace.</p>
      {t < HALL_START && <p className="rounded-xl bg-muted p-3 text-[15px] text-muted-foreground">La halle ouvre à {fmt(HALL_START)}, {EXAMPLE.spaces ? "avec le premier agent qui reçoit un droit" : "au premier droit ou dépôt journalisé"}.</p>}
      {SPACES.map((sp) => {
        const st = spaceAt(sp, t), hot = st.ratio > 0.6
        const commits = sp.commits.filter((c) => c.t <= t)
        const holders = (Object.entries(sp.rights) as [string, Right][]).sort((a, b) => RIGHT_ORDER.indexOf(a[1]) - RIGHT_ORDER.indexOf(b[1]) || holderStart(a[0]) - holderStart(b[0]))
        return (
          <section key={sp.name} className="rounded-xl border p-3 text-[15px]">
            <div className="flex items-baseline gap-2">
              <span className="font-mono font-semibold">{sp.name}</span>
              <span className="text-muted-foreground tabular-nums">v{st.version}</span>
              <span className={"ml-auto tabular-nums " + (hot ? "font-semibold text-[var(--work)]" : "text-muted-foreground")}>{st.version ? formatBytes(st.bytes) : "vide"}</span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: Math.max(st.version ? 1.5 : 0, st.ratio * 100) + "%", background: hot ? "var(--work)" : EXAMPLE.spaces ? "var(--sample)" : "var(--done)" }} /></div>
            {hot && <p className="mt-1 text-[13px] text-[var(--work)]">Plus de 60 % de la limite.</p>}
            <h3 className="mt-3 mb-1 text-[13px] font-semibold text-muted-foreground">Droits</h3>
            <ul className="space-y-1">
              {holders.map(([id, r]) => {
                const on = rightLive(id, t), before = holderStart(id) > t, end = holderEnd(id)
                return (
                  <li key={id} className={"flex items-center gap-2 " + (on ? "" : "opacity-60")}>
                    <Holder id={id} onSelect={onSelect} />
                    <span className="text-[14px]">{RIGHT_NAME[r]}</span>
                    <span className="ml-auto text-[13px] text-muted-foreground">{on ? "en cours" : before ? `dès ${fmt(holderStart(id))}` : `retiré à ${fmt(end ?? t)}`}</span>
                  </li>
                )
              })}
            </ul>
            <h3 className="mt-3 mb-1 text-[13px] font-semibold text-muted-foreground">Dépôts</h3>
            {commits.length ? (
              <ol className="space-y-0.5 text-[14px]">
                {commits.map((c, i) => (
                  <li key={i} className="flex items-baseline gap-2"><span className="w-10 text-muted-foreground tabular-nums">{fmt(c.t)}</span><button type="button" className="font-semibold hover:underline" onClick={() => onSelect(c.a)}>{holderName(c.a)}</button><span className="ml-auto text-muted-foreground tabular-nums">v{c.version ?? i + 1} · {formatBytes(c.bytes)}{c.cell && <> · {c.cell}</>}</span></li>
                ))}
              </ol>
            ) : <p className="text-[14px] text-muted-foreground">Aucun dépôt pour l'instant.</p>}
          </section>
        )
      })}
      {EXAMPLE.spaces && <p className="text-[13px] text-muted-foreground">Exemple : le journal actuel ne garde ni les dépôts ni les droits.</p>}
    </Shell>
  )
}


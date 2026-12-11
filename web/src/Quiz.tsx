import { useEffect, useState } from "react"
import { X } from "lucide-react"
import { QUIZ } from "./data"
import { player } from "./store"
import { Button } from "@/components/ui/button"

type View = "city" | "tl"
/* Test de lisibilité : une question, un moment de la session, un chrono. À refaire dans l'autre vue. */
export function Quiz({ view, onClose }: { view: View; onClose: () => void }) {
  const [res, setRes] = useState<Record<View, (number | null)[]>>({ city: [], tl: [] })
  const [run, setRun] = useState<{ i: number; t0: number; v: View } | null>(null)
  const [shown, setShown] = useState<number[]>([])
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!run) return
    const id = setInterval(() => setElapsed((performance.now() - run.t0) / 1000), 100)
    return () => clearInterval(id)
  }, [run])
  const fmtS = (s: number) => s.toFixed(1) + " s"
  return (
    <div className="flex max-h-full min-h-0 flex-col rounded-2xl border bg-card shadow-[0_8px_24px_-12px_var(--shadow)]">
      <div className="flex items-start gap-2 p-4 pb-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[17px] font-bold">Test des cinq questions</h2>
          <p className="text-[14px] leading-5 text-muted-foreground">Lancez une question, répondez à voix haute, arrêtez le chrono. Puis refaites-le dans l'autre vue. Cible : moins de 10 s.</p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Fermer le test" onClick={onClose}><X /></Button>
      </div>
      <ol className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-3">
        {QUIZ.map((q, i) => (
          <li key={i} className="rounded-xl border p-2.5">
            <p className="text-[15px] leading-6 font-semibold">{i + 1}. {q.q}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {run?.i === i ? (
                <Button size="sm" onClick={() => { const seconds = (performance.now() - run.t0) / 1000; setRes((r) => { const v = [...r[run.v]]; v[i] = seconds; return { ...r, [run.v]: v } }); setRun(null) }}>Répondu · {fmtS(elapsed)}</Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => { player.pause(); player.setT(q.t); setElapsed(0); setRun({ i, t0: performance.now(), v: view }) }}>Lancer en {view === "city" ? "ville" : "chronologie"}</Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setShown((s) => (s.includes(i) ? s.filter((x) => x !== i) : [...s, i]))}>{shown.includes(i) ? "Masquer" : "Réponse"}</Button>
              <span className="ml-auto text-[13px] text-muted-foreground tabular-nums">ville {res.city[i] != null ? fmtS(res.city[i]!) : "—"} · chrono {res.tl[i] != null ? fmtS(res.tl[i]!) : "—"}</span>
            </div>
            {shown.includes(i) && <p className="mt-1.5 text-[14px] leading-6 text-muted-foreground">{q.a}</p>}
          </li>
        ))}
      </ol>
      <p className="border-t px-4 py-2 text-[13px] text-muted-foreground">Les deux vues ne montrent que le passé du curseur. Chronos gardés dans cet onglet seulement.</p>
    </div>
  )
}

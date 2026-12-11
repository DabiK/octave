import { House, Hammer, Landmark, Telescope, TowerControl } from "lucide-react"
import type { Agent, Role } from "./data"

export function RoleIcon({ role, className }: { role: Role; className?: string }) {
  const I = role === "hall" ? Landmark : role === "search" ? Telescope : role === "dev" ? Hammer : role === "review" ? TowerControl : House
  return <I className={className} strokeWidth={2.2} />
}

/* Pastille d'un agent : l'icône de son bâtiment, teintée par son état. */
export function AgentChip({ a, tone = "var(--muted)", size = "md" }: { a: Agent; tone?: string; size?: "sm" | "md" | "lg" }) {
  const box = size === "lg" ? "size-11 rounded-xl" : size === "sm" ? "size-6 rounded-md" : "size-8 rounded-lg"
  const icon = size === "lg" ? "size-5" : size === "sm" ? "size-3.5" : "size-4"
  return (
    <span className={"grid shrink-0 place-items-center text-foreground " + box} style={{ background: tone }}>
      <RoleIcon role={a.role} className={icon} />
    </span>
  )
}

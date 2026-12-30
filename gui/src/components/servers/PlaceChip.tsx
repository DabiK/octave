import { useId, useRef, useState } from "preact/hooks";
import { navigate } from "../../app/history.ts";
import type { ServersControl } from "../../hooks/use-servers.ts";
import { ChevronDown, Cloud, Gear, Laptop, Plus } from "../content/icons.tsx";
import { MenuItem, SessionMenu } from "../layout/SessionMenu.tsx";

/** Où tourne la session, dans la barre de saisie. Son menu la continue sur un serveur, ou en ouvre une autre. */
export function PlaceChip({ servers, session, title, blocked, onNew }: {
  servers: ServersControl; session: string; title?: string; /** Pourquoi cette session ne peut pas partir maintenant. */ blocked?: string; onNew(): void;
}) {
  const button = useRef<HTMLButtonElement>(null), id = useId();
  const [place, setPlace] = useState<{ x: number; y: number }>();
  const close = (focus = false) => { if (focus) button.current?.focus({ preventScroll: true }); setPlace(undefined); };
  const toggle = () => {
    if (place) return close();
    const bounds = button.current!.getBoundingClientRect();
    setPlace({ x: bounds.left, y: bounds.top - 6 });
    void servers.refresh().catch(() => { /* La liste précédente reste. */ });
  };
  const run = (action: () => void) => () => { close(true); action(); };
  const ready = servers.state?.servers.filter(server => server.ready) ?? [], set = (servers.state?.servers.length ?? 0) > 0;
  return <>
    <button ref={button} type="button" class="chip place-chip" aria-haspopup="menu" aria-expanded={!!place} aria-controls={place ? id : undefined}
      title="This session runs on this computer" onClick={toggle}><Laptop />Local<ChevronDown /></button>
    {place && <SessionMenu id={id} title="Where this session runs" anchor={button.current!} {...place} above onClose={close}>
      {ready.map(({ host }) => <MenuItem key={host} label={`Continue on ${host}`} icon={<Cloud />} blocked={blocked}
        run={run(() => servers.choose({ session, host, open: true, ...(title ? { title } : {}) }))} />)}
      <MenuItem label={set ? "Manage servers" : "Continue on a server…"} icon={set ? <Gear /> : <Cloud />} run={run(() => navigate({ page: "settings", section: "servers" }))} />
      <MenuItem label="New session" icon={<Plus />} separated run={run(onNew)} />
    </SessionMenu>}
  </>;
}

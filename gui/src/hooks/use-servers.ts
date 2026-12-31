import { useEffect, useRef, useState } from "preact/hooks";
import type { Launcher } from "../protocol/launcher.ts";
import { moveEnded } from "../protocol/servers.ts";
import type { MoveView, ServerState } from "../protocol/servers.ts";
import { Refusal } from "../protocol/launcher.ts";

/** Session à déplacer, telle que la page la connaît. `host` : le serveur déjà choisi. */
export interface MoveTarget { session: string; title?: string; host?: string; source?: string; folder?: string; open?: boolean }

export interface ServersControl {
  initiated?: boolean;
  /** Absent tant que le service n'a pas répondu, ou s'il ne connaît pas les serveurs. */
  state?: ServerState;
  /** Session pour laquelle la personne choisit un serveur. */
  target?: MoveTarget;
  /** Déplacement à montrer : en cours, ou fini et pas encore lu. */
  move?: MoveView;
  /** La fenêtre du déplacement est réduite : il continue. */
  hidden: boolean;
  refresh(): Promise<void>;
  receive(state: ServerState): void;
  choose(target: MoveTarget | undefined): void;
  start(target: MoveTarget, host: string, enable?: boolean): Promise<void>;
  confirm(include: string[], options?: { worktree?: boolean; overwriteConflicts?: boolean; to?: string }): Promise<void>;
  cancel(): Promise<void>;
  hide(hidden: boolean): void;
  /** La personne a lu le résultat : ni cette page ni une autre ne le remontre. */
  dismiss(): Promise<void>;
}

/** Les serveurs de la personne et le déplacement en cours. Le service les tient : une page rechargée retrouve le sien. */
export function useServers(launcher: Launcher | undefined, onEnded: () => void, hasEdits: (host: string, id: string) => boolean): ServersControl {
  const [state, setState] = useState<ServerState>();
  const initiated = useRef<string | undefined>(undefined);
  const [target, setTarget] = useState<MoveTarget>();
  const [hidden, hide] = useState(false);
  const latest = useRef({ launcher, onEnded });
  latest.current = { launcher, onEnded };
  const show = (move: MoveView) => setState(current => current && { ...current, move });
  const call = () => { if (!latest.current.launcher) throw new Error("Servers are available when Octave runs with the launcher."); return latest.current.launcher.servers; };
  const refresh = async () => { setState(await call()({ action: "state" })); };

  useEffect(() => {
    if (!launcher) return;
    let first = true;
    launcher.servers({ action: "state" }).then(value => {
      if (first) setState(value);
    }, () => { /* Service plus ancien : la page ne propose pas de serveur. */ });
    return () => { first = false; };
  }, [launcher]);

  const move = state?.move, active = move && !moveEnded(move), id = move?.id;
  useEffect(() => {
    if (!launcher || !active || !id) return;
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      try {
        const { move } = await launcher.servers({ action: "progress", move: id });
        if (disposed) return;
        show(move);
      } catch (cause) {
        // Un service relancé ne connaît plus ce déplacement. Une simple coupure se rattrape à la lecture suivante.
        if (!disposed && cause instanceof Refusal) { setState(current => current?.move && { ...current, move: { ...base(current.move), phase: "failed", reason: cause.message, closed: true, unsure: true } }); return; }
      }
      if (!disposed) timer = setTimeout(look, 500);
    };
    timer = setTimeout(look, 300);
    return () => { disposed = true; clearTimeout(timer); };
  }, [launcher, active, id]);
  // La question et le résultat reviennent d'eux-mêmes devant la personne.
  useEffect(() => { if (move && move.phase !== "working") hide(false); }, [move?.phase]);
  useEffect(() => { if (id && !active) latest.current.onEnded(); }, [id, active]);

  return {
    initiated: !!id && initiated.current === id, state, target, hidden, move, refresh, receive: setState, choose: setTarget, hide,
    async start(wanted, host, enable) {
      if (hasEdits(wanted.source ?? "", wanted.session)) throw new Error("Save your file edits first.");
      if (enable) {
        const { check } = await call()({ action: "check", host });
        if (!check.ready || check.root) throw new Error("This server is not ready. Check it in Settings → Servers.");
        setState(await call()({ action: "autoconnect", host, enabled: true, confirmed: true }));
      }
      const { move } = await call()({ action: "move", session: wanted.session, host, source: wanted.source, folder: wanted.folder });
      initiated.current = move.id;
      hide(false);
      show(move);
      setTarget(undefined);
    },
    async confirm(include, options) { if (move?.phase === "review") show((await call()({ action: "confirm", move: move.id, revision: move.revision, include, ...options })).move); },
    async cancel() { if (move) show((await call()({ action: "cancel", move: move.id })).move); },
    async dismiss() {
      if (!id) return;
      setState(current => { if (current?.move?.id !== id) return current; const { move: _read, ...rest } = current; return rest; });
      try { await call()({ action: "dismiss", move: id }); } catch { /* Un service relancé, ou une autre page, l'a déjà oublié. */ }
    },
  };
}

const base = ({ id, session, host, source }: MoveView) => ({ id, session, host, source });

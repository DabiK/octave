import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";
import { AgentRunError } from "./agent-run.ts";
import { formatAgo } from "./chat-theme.ts";
import type { ChatTheme } from "./chat-theme.ts";
import type { ChatUI } from "./chat-ui.ts";
import type { SessionRow, Sessions } from "./engine/sessions.ts";

/** L'écran qui ouvre la liste : la session qu'il montre, et comment passer à une autre. */
export interface SessionHost {
  ui: ChatUI; theme: ChatTheme; sessions: Sessions;
  current: { id: string; folder: string };
  /** `title` : celui de la liste. Une reprise ne relit que le dernier échange, qui donnerait un autre titre à la même conversation. */
  open(request: { folder: string; resume?: string }, title?: string): Promise<void>;
}
const NEW = "new", FILED = "filed", BACK = "back";
const titleOf = (row: SessionRow) => row.title ?? "New session";

/** Dossier donné à `/new` : `~`, absolu, ou relatif à celui de la session. */
export function folderFrom(folder: string, typed: string): string {
  return typed === "~" || typed.startsWith("~/") ? typed : isAbsolute(typed) ? typed : resolve(folder, typed);
}
export const shortFolder = (folder: string): string => folder === homedir() ? "~" : basename(folder) || folder;

/**
 * La liste des sessions, partagée avec l'app. Entrée ouvre, Tab gère, Échap ferme. Une action revient à la liste, relue : ce que
 * les autres fenêtres ont changé entre-temps s'y voit aussi.
 */
export async function browseSessions(host: SessionHost): Promise<void> {
  const { ui, theme, sessions, current } = host, { symbols } = theme;
  let selected: string | undefined, filed = false;
  for (;;) {
    const list = await sessions.list(), archived = new Set(list.archived.map(({ id }) => id));
    // Une session fermée sans aucun message n'a rien à reprendre. Celles qui tournent d'abord, puis l'ordre d'activité du service.
    const rows = filed ? [...list.archived, ...list.trashed]
      : list.sessions.filter(row => row.title || row.state !== "saved").sort((a, b) => Number(a.state === "saved") - Number(b.state === "saved"));
    const sign = { running: [...symbols.running][0]!, open: symbols.done, saved: symbols.closed }, hidden = list.archived.length + list.trashed.length;
    const items = [
      ...(filed ? [] : [{ value: NEW, label: "+ New session", description: `in ${shortFolder(current.folder)}` }]),
      ...rows.map(row => ({ value: row.id, label: `${sign[row.state]} ${titleOf(row)}`, description: [...(filed ? [archived.has(row.id) ? "archived" : "in Trash"] : []),
        ...(row.state === "saved" || row.id === current.id && row.state === "open" ? [] : [row.state]), shortFolder(row.folder), ...(row.state === "running" ? [] : [formatAgo(row.at)])].join(" · ") })),
      ...(filed ? [{ value: BACK, label: `${symbols.closed} Back to sessions`, description: "" }]
        : hidden ? [{ value: FILED, label: `${symbols.closed} Archive and Trash`, description: `${hidden} session${hidden === 1 ? "" : "s"}` }] : []),
    ];
    let managed: string | undefined;
    const picked = await ui.choose({ title: filed ? "Archive and Trash" : "Sessions", filter: true, current: current.id, selected, items, enter: "open",
      tab: { label: "manage", pick: value => { managed = value; } } });
    const row = rows.find(({ id }) => id === (managed ?? picked));
    selected = managed ?? picked;
    if (row && (managed || filed)) { if (await manage(host, row, filed ? archived.has(row.id) ? "archived" : "trashed" : undefined)) return; }
    else if (picked === NEW) return host.open({ folder: current.folder });
    else if (picked === FILED || picked === BACK) { filed = picked === FILED; selected = undefined; }
    else if (row) return row.id === current.id ? undefined : host.open({ folder: row.folder, resume: row.id }, row.title);
    else if (!managed) return;
  }
}

/** Les gestes sur une session. Rend `true` si l'écran passe à une session, ou s'en va avec la sienne. */
async function manage({ ui, sessions, current, open }: SessionHost, row: SessionRow, collection?: "archived" | "trashed"): Promise<boolean> {
  const { id, folder } = row, shown = id === current.id;
  const trash = { value: "delete", label: "Move to Trash", description: "You can restore it later" };
  const action = await ui.choose({ title: titleOf(row), items: collection
    ? [{ value: "reopen", label: "Restore and open" }, { value: "restore", label: "Restore" }, ...(collection === "archived" ? [trash] : [])]
    : [...(shown ? [] : [{ value: "open", label: "Open" }]), { value: "rename", label: "Rename" },
      ...(row.state === "saved" ? [] : [{ value: "close", label: "Close", description: shown ? "Save it, free its memory and leave" : "Save it and free its memory" }]),
      { value: "archive", label: "Archive", description: "Keep it out of the list" }, trash] });
  if (action === "open") { await open({ folder, resume: id }, row.title); return true; }
  if (action === "rename") {
    const name = await ui.promptText({ title: "Rename the session", value: row.title ?? "" });
    if (name) { await sessions.rename(id, name); if (shown) ui.setTitle(name); }
  } else if (action === "close") {
    if (row.state === "running") throw new AgentRunError("This session is running a turn. Open it and press Ctrl+C first.");
    ui.note(`Saving and closing ${titleOf(row)}`);
    await sessions.close(id);
    // Le moteur de cet écran annonce lui-même sa fermeture.
    return shown;
  } else if (action === "archive" || action === "delete" || action === "restore" || action === "reopen") {
    await sessions.file(id, action === "reopen" ? "restore" : action);
    if (action === "reopen") { await open({ folder, resume: id }, row.title); return true; }
  }
  return false;
}

// Mises à jour d'Octave, par le pont de l'app de bureau (desktop/preload.cjs). Un seul store pour la fenêtre : la barre latérale
// et les réglages disent la même chose, et l'app, qui refuse deux demandes à la fois, les reçoit l'une après l'autre.
import type { Launcher } from "../protocol/launcher.ts";
import type { Subscription } from "./store.ts";

export interface Version { version: string; installed?: string; head?: string; dirty: boolean; /** Version téléchargée, sans dépôt Git. */ release?: boolean }
export interface Update { before: string; target: string }
interface Failure { error: string }
export interface DesktopUpdates {
  version(): Promise<Version | Failure>;
  check(): Promise<Update | Failure>;
  install(): Promise<{ cancelled: true } | Failure>;
}
declare global { interface Window { octaveUpdates?: DesktopUpdates } }

export interface UpdatesState {
  /** Faux dans un navigateur : seule l'app de bureau sait se mettre à jour. */ supported: boolean;
  version?: Version; update?: Update; available: boolean;
  /** Ce que l'app est en train de faire, vide au repos. */ busy: string;
}

/** Chaque demande rend la raison de son échec, ou une chaîne vide : à l'endroit qui l'a faite de la montrer. */
export interface UpdatesStore extends Subscription {
  readonly state: UpdatesState;
  read(): Promise<string>;
  check(): Promise<string>;
  /** Vérifie de nouveau, prévient si des sessions travaillent, sinon demande l'installation à l'app, qui la fait confirmer. */
  install(launcher?: Launcher): Promise<string>;
  /** Vérifie maintenant puis toutes les heures, sans montrer un échec que personne n'a demandé. Rend l'arrêt. */
  follow(): () => void;
}

/** Après un échec (hors ligne, page rechargée pendant une vérification), un seul nouvel essai avant l'heure suivante. */
const EVERY_MS = 60 * 60_000, RETRY_MS = 5 * 60_000;
const CHECKING = "Checking GitHub…";
export const shortCommit = (sha: string) => sha.slice(0, 10);

export function createUpdatesStore(app: DesktopUpdates | undefined): UpdatesStore {
  const state: UpdatesState = { supported: !!app, available: false, busy: "" };
  const listeners = new Set<() => void>();
  let version = 0, last: Promise<unknown> = Promise.resolve(), installing = false;
  const set = (next: Partial<UpdatesState>) => {
    Object.assign(state, next);
    const { update } = state, installed = state.version?.installed ?? state.version?.head;
    state.available = !!update && (update.target !== installed || update.target !== update.before);
    version++;
    for (const listener of [...listeners]) listener();
  };

  function queue(busy: string, task: (app: DesktopUpdates) => Promise<string>): Promise<string> {
    if (!app) return Promise.resolve("");
    const result = last.then(async () => {
      set({ busy });
      try { return await task(app); } catch { return "Could not reach the desktop app. Reopen Octave and try again."; }
      finally { set({ busy: "" }); }
    });
    last = result;
    return result;
  }
  async function readVersion(app: DesktopUpdates): Promise<string> {
    const result = await app.version();
    if ("error" in result) return result.error;
    set({ version: result });
    return "";
  }
  /** La version d'abord : sans réseau, elle s'affiche sans attendre GitHub. Un échec garde la dernière mise à jour connue. */
  async function look(app: DesktopUpdates): Promise<string> {
    const failure = await readVersion(app);
    if (failure) return failure;
    const result = await app.check();
    if ("error" in result) return result.error;
    set({ update: result });
    return "";
  }

  return {
    state,
    get version() { return version; },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    read: () => queue("Reading version…", readVersion),
    check: () => queue(CHECKING, look),
    async install(launcher) {
      if (installing) return "";
      installing = true;
      const offered = state.available;
      try {
        return await queue(CHECKING, async app => {
          // La copie a pu changer depuis la dernière vérification : `octave update` dans un terminal, par exemple.
          const failure = await look(app);
          if (failure || offered && !state.available) return failure;
          // Le service de cette machine, même si la page montre une session d'un serveur. Sans réponse, il refusera lui-même de s'arrêter.
          const home = await (launcher?.at?.("") ?? launcher)?.home().catch(() => undefined), running = home?.running?.length ?? 0;
          if (running) return running === 1 ? "1 session is running a turn. Update once it finishes." : `${running} sessions are running a turn. Update once they finish.`;
          set({ busy: state.version?.release ? "Once you confirm, Octave downloads the new version, then restarts. This can take a few minutes…" : "Waiting for confirmation and restart…" });
          const result = await app.install();
          return "error" in result ? result.error : "";
        });
      } finally { installing = false; }
    },
    follow() {
      let timer: ReturnType<typeof setTimeout> | undefined, stopped = !app;
      const check = async (again = false) => {
        // La confirmation peut rester ouverte des heures : ne pas empiler de vérifications derrière elle.
        const failed = installing || await queue(CHECKING, look);
        if (!stopped) timer = setTimeout(check, failed && !again ? RETRY_MS : EVERY_MS, !!failed && !again);
      };
      if (app) void check();
      return () => { stopped = true; clearTimeout(timer); };
    },
  };
}

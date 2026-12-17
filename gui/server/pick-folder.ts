// Sélecteur de dossiers du système, ouvert par le lanceur à la demande de la page.
// Un champ <input type="file"> ne donne jamais le chemin absolu d'un dossier et ferait lire au navigateur tout son contenu :
// le lanceur, qui tourne sur la même machine, ouvre donc la fenêtre de l'OS et ne rend que le dossier choisi.
import { spawn } from "node:child_process";
import { resolveFolder } from "./home.ts";

/** Fin d'une fenêtre : code de sortie, sorties bornées, et `missing` quand la commande n'existe pas sur la machine. */
export interface DialogOutcome { code: number | null; stdout: string; stderr: string; missing?: boolean }
export type DialogRun = (command: string, args: string[], signal: AbortSignal) => Promise<DialogOutcome>;
interface Dialog { command: string; args: string[]; cancelled(outcome: DialogOutcome): boolean }

const PROMPT = "Choisir le dossier de la session";
// Script fixe : le dossier de départ arrive en argument, jamais dans le texte du script. `activate` met la fenêtre devant le navigateur.
// Un dossier de départ disparu ouvre la fenêtre sans point de départ.
const MAC_SCRIPT = [
  "on run argv",
  "activate",
  "if (count of argv) > 0 then",
  "try",
  "set start to (POSIX file (item 1 of argv)) as alias",
  "on error",
  `return POSIX path of (choose folder with prompt "${PROMPT}")`,
  "end try",
  `return POSIX path of (choose folder with prompt "${PROMPT}" default location start)`,
  "end if",
  `return POSIX path of (choose folder with prompt "${PROMPT}")`,
  "end run",
];
/** Une fenêtre laissée ouverte se ferme d'elle-même : un nouveau choix reste possible. */
export const PICK_TIMEOUT_MS = 10 * 60 * 1000;

/** Fenêtres à essayer dans l'ordre. macOS : AppleScript ; Linux : zenity puis kdialog. Ailleurs : aucune, le chemin se saisit. */
export function folderDialogs(platform: NodeJS.Platform, start?: string): Dialog[] {
  if (platform === "darwin") return [{ command: "osascript", args: [...MAC_SCRIPT.flatMap(line => ["-e", line]), ...(start ? [start] : [])],
    // -128 : l'utilisateur a annulé.
    cancelled: outcome => outcome.code !== 0 && /\(-128\)/.test(outcome.stderr) }];
  if (platform === "linux") return [
    { command: "zenity", args: ["--file-selection", "--directory", `--title=${PROMPT}`, ...(start ? [`--filename=${start}/`] : [])], cancelled: outcome => outcome.code === 1 },
    { command: "kdialog", args: ["--title", PROMPT, "--getexistingdirectory", start ?? "."], cancelled: outcome => outcome.code === 1 },
  ];
  return [];
}

const LIMIT = 16_384;
export const runDialog: DialogRun = (command, args, signal) => new Promise(done => {
  let stdout = "", stderr = "";
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], signal });
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { if (stdout.length < LIMIT) stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { if (stderr.length < LIMIT) stderr += chunk; });
  child.once("error", error => done({ code: null, stdout, stderr, ...((error as NodeJS.ErrnoException).code === "ENOENT" ? { missing: true } : {}) }));
  child.once("close", code => done({ code, stdout, stderr }));
});

export interface FolderPicker {
  /** Ouvre la fenêtre, partant de `start`. Rend le dossier réel choisi, ou `undefined` si elle est annulée ou fermée par `signal`. */
  pick(start?: string, signal?: AbortSignal): Promise<string | undefined>;
  /** Ferme la fenêtre ouverte, s'il y en a une. */
  close(): void;
}

/** Une seule fenêtre à la fois. Le chemin rendu repasse par `resolveFolder` : seul un dossier existant en sort. */
export function createFolderPicker(options: { platform?: NodeJS.Platform; run?: DialogRun; timeoutMs?: number; environment?: NodeJS.ProcessEnv } = {}): FolderPicker {
  const run = options.run ?? runDialog, platform = options.platform ?? process.platform, environment = options.environment ?? process.env;
  let open: AbortController | undefined;
  return {
    async pick(start, signal) {
      if (open) throw new Error("Un sélecteur de dossier est déjà ouvert.");
      const dialogs = folderDialogs(platform, start);
      if (!dialogs.length) throw new Error("Pas de sélecteur de dossier sur ce système : saisissez le chemin.");
      // Sans affichage, zenity et kdialog sortiraient comme une annulation : la page ne saurait pas pourquoi rien ne s'ouvre.
      if (platform === "linux" && !environment.DISPLAY && !environment.WAYLAND_DISPLAY) throw new Error("Pas d’affichage graphique pour la fenêtre de choix : saisissez le chemin.");
      const controller = new AbortController();
      open = controller;
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, options.timeoutMs ?? PICK_TIMEOUT_MS);
      try {
        if (signal?.aborted) return undefined;
        for (const dialog of dialogs) {
          const outcome = await run(dialog.command, dialog.args, controller.signal);
          if (controller.signal.aborted) return undefined;
          if (outcome.missing) continue;
          if (dialog.cancelled(outcome)) return undefined;
          const chosen = outcome.stdout.replace(/\r?\n$/, "");
          if (outcome.code !== 0 || !chosen) throw new Error("Le sélecteur de dossier a échoué : saisissez le chemin.");
          return await resolveFolder(chosen);
        }
        throw new Error("Aucun sélecteur de dossier sur cette machine (zenity ou kdialog) : saisissez le chemin.");
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (open === controller) open = undefined;
      }
    },
    close() { open?.abort(); },
  };
}

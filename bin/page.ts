// Page de l'interface web construite pour `octave --gui` : un tampon dans gui/dist dit de quelles sources elle vient.
// Le propriétaire change souvent de branche dans sa copie : la page se reconstruit dès que ses sources ne sont plus celles du tampon.
// `node bin/page.ts` la construit si elle est absente ou périmée ; `--force` la reconstruit toujours (installation, mise à jour).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Ce qui entre dans la page : tout gui/ sauf la page construite et le serveur local, le manifeste et le verrou npm,
 * et l'arbre réellement installé (`node_modules/.package-lock.json`, réécrit par npm) : une page construite avant `npm ci` se refait après.
 */
export const PAGE_INPUTS = ["gui", "package.json", "package-lock.json", "node_modules/.package-lock.json"] as const;
const EXCLUDED = ["gui/dist/", "gui/server/"];

/** Dans gui/dist : `vite build` vide ce dossier, donc un build fait à la main efface le tampon au lieu de le rendre faux. */
export const PAGE_STAMP = "gui/dist/.octave-page.json";

function files(home: string, input: string): string[] {
  const path = join(home, input);
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [input];
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(home, join(entry.parentPath, entry.name)).split(sep).join("/"))
    // Fichiers et dossiers cachés (.DS_Store, .harness-state d'une session lancée depuis gui/) hors de la page.
    .filter(file => !file.split("/").some(segment => segment.startsWith(".")) && !EXCLUDED.some(prefix => file.startsWith(prefix)));
}

/** Empreinte du contenu (chemins et octets), indépendante des dates : un changement de branche sans effet sur la page la garde. */
export function pageFingerprint(home: string): string {
  const hash = createHash("sha256");
  for (const file of PAGE_INPUTS.flatMap(input => files(home, input)).sort()) {
    const content = readFileSync(join(home, file));
    hash.update(`${file}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex");
}

export type PageState = "current" | "missing" | "stale";

export function pageState(home: string): PageState {
  if (!existsSync(join(home, "gui/dist/index.html"))) return "missing";
  try {
    const stamp = JSON.parse(readFileSync(join(home, PAGE_STAMP), "utf8")) as { fingerprint?: unknown } | null;
    return stamp?.fingerprint === pageFingerprint(home) ? "current" : "stale";
  } catch { return "stale"; }
}

/** Construit la page avec le Vite du dépôt, lancé par ce Node : rien n'est cherché dans le PATH. Le tampon n'est écrit qu'après un build réussi. */
export function buildPage(home: string, node = process.execPath): void {
  const vite = join(home, "node_modules/vite/bin/vite.js");
  if (!existsSync(vite)) throw new Error(`Missing dependencies in ${home}. Run npm ci or octave update.`);
  // Empreinte prise avant : une source modifiée pendant le build rendra la page périmée au prochain lancement.
  const fingerprint = pageFingerprint(home);
  const result = spawnSync(node, [vite, "build", "--config", join(home, "gui/vite.config.ts"), "--logLevel", "warn"],
    { cwd: home, stdio: ["ignore", "inherit", "inherit"] });
  if (result.error || result.status !== 0) throw new Error("Web page build failed. See the output above.");
  writeFileSync(join(home, PAGE_STAMP), `${JSON.stringify({ fingerprint })}\n`);
}

/** Construit la page si elle est absente ou périmée, ou toujours avec `force`, et dit pourquoi. Renvoie l'état trouvé avant. */
export function ensurePage(home: string, say: (line: string) => void, node = process.execPath, force = false): PageState {
  const state = pageState(home);
  if (state === "current" && !force) return state;
  say(state === "current" ? "Building the web page…" : "Web page missing or outdated. Building…");
  buildPage(home, node);
  return state;
}

// Chemins réels : Node résout les liens symboliques dans import.meta.url, pas dans argv.
if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  const home = fileURLToPath(new URL("..", import.meta.url));
  const args = process.argv.slice(2), force = args.includes("--force");
  try {
    if (args.some(arg => arg !== "--force")) throw new Error("Usage: node bin/page.ts [--force]");
    if (ensurePage(home, line => process.stdout.write(`${line}\n`), process.execPath, force) === "current" && !force) process.stdout.write("Web page already up to date.\n");
  } catch (error) {
    process.stderr.write(`[error] ${error instanceof Error ? error.message : "Could not build the web page."}\n`);
    process.exitCode = 1;
  }
}

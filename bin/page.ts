// Page de l'interface web construite pour `octave --gui` : un tampon dans gui/dist dit de quelles sources elle vient.
// Le propriétaire change souvent de branche dans sa copie : la page se reconstruit dès que ses sources ne sont plus celles du tampon.
// `node bin/page.ts` la construit si elle est absente ou périmée (installation, mise à jour).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Ce qui entre dans la page : sources de gui/ (sans le serveur local) et dépendances verrouillées. */
export const PAGE_INPUTS = ["gui/index.html", "gui/session-id.ts", "gui/vite.config.ts", "gui/src", "package-lock.json"] as const;

/** Dans gui/dist : `vite build` vide ce dossier, donc un build fait à la main efface le tampon au lieu de le rendre faux. */
export const PAGE_STAMP = "gui/dist/.octave-page.json";

function files(home: string, input: string): string[] {
  const path = join(home, input);
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [input];
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.name.startsWith("."))
    .map(entry => relative(home, join(entry.parentPath, entry.name)).split(sep).join("/"));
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
  if (!existsSync(vite)) throw new Error(`Dépendances absentes dans ${home} : lancez npm ci (ou octave update).`);
  // Empreinte prise avant : une source modifiée pendant le build rendra la page périmée au prochain lancement.
  const fingerprint = pageFingerprint(home);
  const result = spawnSync(node, [vite, "build", "--config", join(home, "gui/vite.config.ts"), "--logLevel", "warn"],
    { cwd: home, stdio: ["ignore", "inherit", "inherit"] });
  if (result.error || result.status !== 0) throw new Error("La construction de la page a échoué (voir ci-dessus).");
  writeFileSync(join(home, PAGE_STAMP), `${JSON.stringify({ fingerprint })}\n`);
}

/** Construit la page si besoin et dit pourquoi. Renvoie l'état trouvé avant. */
export function ensurePage(home: string, say: (line: string) => void, node = process.execPath): PageState {
  const state = pageState(home);
  if (state === "current") return state;
  say("Page absente ou périmée : construction…");
  buildPage(home, node);
  return state;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const home = fileURLToPath(new URL("..", import.meta.url));
  try {
    if (ensurePage(home, line => process.stdout.write(`${line}\n`)) === "current") process.stdout.write("Page déjà à jour.\n");
  } catch (error) {
    process.stderr.write(`[erreur] ${error instanceof Error ? error.message : "Construction de la page impossible."}\n`);
    process.exitCode = 1;
  }
}

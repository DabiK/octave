// L'app Google d'Octave, telle que Google la donne à télécharger. Jamais dans le dépôt, qui est public : celle des réglages de la
// personne, sinon celle que la CI glisse dans les versions téléchargées (scripts/build-release.ts).
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleOf } from "../../bin/bundle.ts";
import { AgentRunError } from "../agent-run.ts";
import type { GoogleApp } from "./google.ts";

const name = "google-client.json";
const octave = fileURLToPath(new URL("../..", import.meta.url));
const find = (settings: string, home = octave) => [join(settings, name), ...(bundleOf(home) ? [join(home, name)] : [])].find(path => existsSync(path));
export const hasGoogleApp = (settings: string, home?: string) => find(settings, home) !== undefined;
/** `undefined` : aucun fichier. Un fichier inutilisable le dit, sans en citer le contenu. */
export function googleApp(settings: string, home?: string): GoogleApp | undefined {
  const path = find(settings, home);
  if (!path) return;
  try {
    if (statSync(path).size > 65536) throw new Error();
    const { installed } = JSON.parse(readFileSync(path, "utf8")), { client_id: id, client_secret: secret } = installed;
    if (typeof id !== "string" || !/^[\w-]{1,200}\.apps\.googleusercontent\.com$/.test(id) || typeof secret !== "string" || !/^[\w-]{8,200}$/.test(secret)) throw new Error();
    return { id, secret };
  } catch { throw new AgentRunError(`${name} is not a Google client for a desktop app. Download it again from Google Cloud.`); }
}

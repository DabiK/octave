// L'app Google d'Octave, telle que Google la donne à télécharger. Elle reste dans le dossier privé des réglages : le dépôt est public.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import type { GoogleApp } from "./google.ts";

const name = "google-client.json";
export const hasGoogleApp = (settings: string) => existsSync(join(settings, name));
/** `undefined` : aucun fichier. Un fichier inutilisable le dit, sans en citer le contenu. */
export function googleApp(settings: string): GoogleApp | undefined {
  if (!hasGoogleApp(settings)) return;
  const path = join(settings, name);
  try {
    if (statSync(path).size > 65536) throw new Error();
    const { installed } = JSON.parse(readFileSync(path, "utf8")), { client_id: id, client_secret: secret } = installed;
    if (typeof id !== "string" || !/^[\w-]{1,200}\.apps\.googleusercontent\.com$/.test(id) || typeof secret !== "string" || !/^[\w-]{8,200}$/.test(secret)) throw new Error();
    return { id, secret };
  } catch { throw new AgentRunError(`${name} is not a Google client for a desktop app. Download it again from Google Cloud.`); }
}

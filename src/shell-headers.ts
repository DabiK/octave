import { AgentRunError } from "./agent-run.ts";

/**
 * Variables que les bibliothèques d'OpenAI, d'Anthropic et de Google lisent elles-mêmes à chaque appel. Pi choisit la bibliothèque selon le
 * protocole du modèle, pas selon le fournisseur : laissées en place, elles partent aussi chez OpenRouter, xAI, OpenCode Go ou GitHub Copilot,
 * et un `Authorization` y remplace la clé du fournisseur. Les deux dernières donnent aux appels Gemini un chemin de Vertex AI, que l'API Gemini n'a pas.
 */
const SDK_VARIABLES = ["OPENAI_CUSTOM_HEADERS", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "ANTHROPIC_CUSTOM_HEADERS",
  "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GENAI_USE_ENTERPRISE"] as const;
type SdkVariable = (typeof SDK_VARIABLES)[number];

/** Valeurs retirées de `process.env`, gardées pour tous les accès du processus. */
const taken: Partial<Record<SdkVariable, string>> = {};

/** En-têtes que chaque bibliothèque pose elle-même : ceux du shell les remplacent. Les autres déjà présents viennent de Pi, qui les garde. */
const REPLACED: Record<string, RegExp> = {
  openai: /^(authorization|accept|x-stainless-.+)$/,
  anthropic: /^(authorization|x-api-key|anthropic-version|x-stainless-.+)$/,
};

/** Lit les variables comme le font ces bibliothèques : une ligne `Nom: valeur` par en-tête, la dernière l'emporte. */
function shellHeaders(provider: string): Map<string, string> {
  const headers = new Map<string, string>();
  const add = (variable: SdkVariable, name: string, value: string) => {
    // L'erreur d'origine cite parfois la valeur, qui peut être un jeton.
    try { new Headers([[name, value]]); } catch { throw new AgentRunError(`${variable} does not contain a valid HTTP header.`); }
    headers.set(name.toLowerCase(), value);
  };
  const lines = (variable: SdkVariable) => {
    for (const line of taken[variable]?.trim().split("\n") ?? []) {
      const colon = line.indexOf(":");
      if (colon >= 0) add(variable, line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
  };
  if (provider === "openai") {
    const organization = taken.OPENAI_ORG_ID?.trim(), project = taken.OPENAI_PROJECT_ID?.trim();
    if (organization) add("OPENAI_ORG_ID", "OpenAI-Organization", organization);
    if (project) add("OPENAI_PROJECT_ID", "OpenAI-Project", project);
    lines("OPENAI_CUSTOM_HEADERS");
  }
  if (provider === "anthropic") lines("ANTHROPIC_CUSTOM_HEADERS");
  return headers;
}

/**
 * À appeler avant chaque appel à un modèle : retire ces variables du processus et rend le `fetch` qui ajoute leurs en-têtes aux seuls appels du
 * fournisseur qu'elles nomment. Pas plus tôt : le serveur de la page crée aussi un accès, sans appeler de modèle, et transmet son environnement
 * aux moteurs qu'il lance. `call` : en-têtes choisis pour cet appel, qui passent devant, `null` compris.
 */
export function shellFetch(provider: string, call: Record<string, string | null> = {}, send?: typeof fetch): typeof fetch | undefined {
  for (const name of SDK_VARIABLES) {
    const value = process.env[name];
    if (value === undefined) continue;
    taken[name] = value;
    delete process.env[name];
  }
  const added = shellHeaders(provider);
  for (const name of Object.keys(call)) added.delete(name.toLowerCase());
  if (!added.size) return send;
  return (input, init) => {
    const headers = new Headers(init?.headers);
    for (const [name, value] of added) if (!headers.has(name) || REPLACED[provider]!.test(name)) headers.set(name, value);
    return (send ?? globalThis.fetch)(input, { ...init, headers });
  };
}

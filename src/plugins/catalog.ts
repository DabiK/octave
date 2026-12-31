// Catalogue éditorial embarqué. Aucun code distant, aucun secret et aucune requête au démarrage.
import publishers from "./publishers.json" with { type: "json" };
export type Publisher = (typeof publishers)[number];
export interface Listing {
  id: string; name: string; publisher: string; category: string; description: string; auth: string;
  official?: Publisher; config?: string;
}

// Compatibilité vérifiée séparément de la provenance. Pas d’OAuth MCP générique.
const destinations = new Map([
  ["render", "https://mcp.render.com/mcp"],
  ["amplitude-docs", "https://amplitude.com/docs/api/mcp"],
  ["aws-knowledge", "https://knowledge-mcp.global.api.aws"],
  ["cloudflare-docs", "https://docs.mcp.cloudflare.com/mcp"],
  ["deepwiki", "https://mcp.deepwiki.com/mcp"],
  ["google-developer-knowledge", "https://developerknowledge.googleapis.com/mcp"],
  ["microsoft-learn", "https://learn.microsoft.com/api/mcp"],
  ["openai-docs", "https://developers.openai.com/mcp"],
  ["coingecko", "https://mcp.api.coingecko.com/mcp"],
  ["firecrawl", "https://mcp.firecrawl.dev/v2/mcp"],
  ["google-maps", "https://mapstools.googleapis.com/mcp"],
  ["hugging-face", "https://huggingface.co/mcp"],
  ["parallel", "https://mcp.parallel.ai/mcp"],
 ]);
function preset(item: Publisher): string | undefined {
  const { id, transport, url, auth } = item;
  if (destinations.get(id) !== url || transport !== "streamable-http") return;
  const headers = id === "render" ? { Authorization: "Bearer ${input:API_KEY}" }
    : id === "google-maps" ? { "X-Goog-Api-Key": "${input:API_KEY}" } : undefined;
  if (auth !== (headers ? "api-key" : "none")) return;
  const inputs = headers ? [{ id: "API_KEY", type: "promptString", password: true }] : [];
  return JSON.stringify({ servers: { [id]: { url, headers } }, inputs });
}
export const catalog: Listing[] = [
  { id: "notes", name: "Notes", publisher: "Octave", category: "Demo", description: "Search fictional notes with a local MCP server.", auth: "No account" },
  { id: "gmail", name: "Gmail", publisher: "Octave", category: "Email", description: "Find matching message IDs. No message bodies, drafts or sending.", auth: "Google account" },
  ...publishers.map(official => ({ ...official, id: official.id.replaceAll("-", "_"), official, config: preset(official) })),
];
export const installable = new Set(catalog.filter(item => !item.official || item.config).map(item => item.id));
export const direct = catalog.filter(item => item.config && item.auth === "none");

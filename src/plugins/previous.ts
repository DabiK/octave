// Un profil antérieur n’a enregistré que « added:<id> ». Ces adresses sont nécessaires
// pour rouvrir ses choix, jamais pour créer de nouveaux ajouts. Aucun accès au démarrage.
export const previousURLs = new Map([
  ["amplitude_docs", "https://amplitude.com/docs/api/mcp"],
  ["aws_knowledge", "https://knowledge-mcp.global.api.aws"],
  ["cloudflare_docs", "https://docs.mcp.cloudflare.com/mcp"],
  ["deepwiki", "https://mcp.deepwiki.com/mcp"],
  ["google_developer_knowledge", "https://developerknowledge.googleapis.com/mcp"],
  ["coingecko", "https://mcp.api.coingecko.com/mcp"],
  ["firecrawl", "https://mcp.firecrawl.dev/v2/mcp"],
  ["hugging_face", "https://huggingface.co/mcp"],
  ["parallel", "https://mcp.parallel.ai/mcp"],
]);

// Deux assistants pouvaient rester en attente avant le premier import chiffré.
export const previousSetup = [
  { id: "render", name: "Render", url: "https://mcp.render.com/mcp", headers: { Authorization: "Bearer ${input:API_KEY}" } },
  { id: "google_maps", name: "Google Maps Experience", url: "https://mapstools.googleapis.com/mcp", headers: { "X-Goog-Api-Key": "${input:API_KEY}" } },
].map(({ id, name, url, headers }) => ({ id, name, url, config: JSON.stringify({
  servers: { [id.replaceAll("_", "-")]: { url, headers } }, inputs: [{ id: "API_KEY", type: "promptString", password: true }],
}) }));

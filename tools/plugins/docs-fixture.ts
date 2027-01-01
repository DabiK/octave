// Réponses synthétiques. Jamais d’appel réseau vers les éditeurs dans la démo ni les tests.
const dialect = "https://json-schema.org/draft/2020-12/schema";
const text = { type: "string" };
const tool = (name: string, properties: object, required?: string[]) => ({
  name, annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties, required, $schema: dialect },
});
export function documentationFixture(url: string, init?: RequestInit) {
  if (new Headers(init?.headers).has("Authorization")) throw new Error("Expected a public search.");
  if (init?.method !== "POST") return new Response(null, { status: 405 });
  const { id, method, params } = JSON.parse(String(init.body));
  if (id === undefined) return new Response(null, { status: 202 });
  const reply = (result: object) => Response.json({ jsonrpc: "2.0", id, result });
  if (method === "initialize") return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } });
  if (method === "tools/list") {
    const tools = url === "https://mcp.context7.com/mcp" ? [
      tool("resolve-library-id", { query: text, libraryName: text }, ["query", "libraryName"]),
      tool("query-docs", { libraryId: text, query: text, language: text, version: text }, ["libraryId", "query"]),
    ] : url === "https://learn.microsoft.com/api/mcp" ? [{ name: "microsoft_docs_search", annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: { query: { type: "string", default: null } } }, outputSchema: { type: "object" } }]
      : url === "https://developers.openai.com/mcp" ? [tool("search_openai_docs", {
        query: { type: "string", minLength: 1 }, limit: { type: "integer", minimum: 1, maximum: 50 }, cursor: text,
      }, ["query"])] : [];
    return reply({ tools: [...tools, tool("unlisted", {}, [])] });
  }
  const { query, limit, libraryName, libraryId } = params.arguments;
  const content = `Offline example: ${query}`;
  const result = params.name === "microsoft_docs_search" ? JSON.stringify({ results: [{ content: content + " ".repeat(2500), contentUrl: "https://learn.microsoft.com/" }] })
    : params.name === "search_openai_docs" && limit === 2 ? JSON.stringify({ hits: [{ content, url: "https://developers.openai.com/" }] })
    : params.name === "resolve-library-id" && libraryName ? `${content} · /preactjs/preact`
    : params.name === "query-docs" && libraryId ? `${content} · ${libraryId}` : undefined;
  if (!result || method !== "tools/call") throw new Error("Unexpected call.");
  return reply({ content: [{ type: "text", text: result }] });
}

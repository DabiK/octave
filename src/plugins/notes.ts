// Serveur MCP sans identifiant. Utilisé en mémoire, sur stdio et en HTTP par les fixtures.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const notes = ["Paris · Book the train on Friday.", "Berlin · Meet the design team.", "Paris · Visit the new library."];
export function demoServer(name = "search-notes", suffix = "") {
  const server = new Server({ name: "octave-notes", version: "1" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name, annotations: { readOnlyHint: true }, inputSchema: {
    type: "object" as const, properties: { query: { type: "string" }, limit: { type: "integer" }, "include-archived": { type: "boolean" } },
    required: ["query"], additionalProperties: false,
  } }] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const args = params.arguments, query = args?.query;
    if (params.name !== name || typeof query !== "string" || !query.trim() || query.length > 500) throw new Error("Invalid search.");
    const rows = args?.["include-archived"] === true ? [...notes, "Paris · Archive."] : notes;
    const matches = rows.filter(note => note.toLowerCase().includes(query.toLowerCase())).slice(0, Number(args?.limit ?? 4));
    return { content: matches.map(text => ({ type: "text" as const, text: text + suffix })) };
  });
  return server;
}

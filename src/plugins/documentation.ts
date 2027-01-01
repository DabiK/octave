// Adaptations réservées aux destinations publiques intégrées. Ni compilation de schéma
// distant, ni exécution de valeurs par défaut. Un changement de contrat bloque la connexion.
import { isDeepStrictEqual } from "node:util";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Listing } from "./catalog.ts";
import { alias, convertTools } from "./schema.ts";

const string = { type: "string" };
const dialect = "https://json-schema.org/draft/2020-12/schema";
const contracts = new Map([
  ["resolve-library-id", {
    schema: { type: "object", $schema: dialect, properties: { query: string, libraryName: string }, required: ["query", "libraryName"] },
    fields: ["libraryName", "query"], description: "Find a library ID by name and topic.", example: "useEffect cleanup",
  }],
  ["query-docs", {
    schema: { type: "object", $schema: dialect, properties: { libraryId: string, query: string, language: string, version: string }, required: ["libraryId", "query"] },
    fields: ["libraryId", "query"], description: "Look up examples using a Context7 library ID.", example: "useEffect cleanup",
  }],
  ["microsoft_docs_search", {
    schema: { type: "object", properties: { query: { type: "string", default: null } } },
    fields: ["query"], description: "Search Microsoft Learn.", example: "Azure Functions HTTP trigger",
  }],
  ["search_openai_docs", {
    schema: { type: "object", $schema: dialect, properties: { query: { type: "string", minLength: 1 },
      limit: { type: "integer", minimum: 1, maximum: 50 }, cursor: string }, required: ["query"] },
    fields: ["query"], description: "Search OpenAI developer documentation.", example: "Responses API",
  }],
]);

function incompatible(): never { throw new Error("Unsupported documentation service response."); }

export function documentationTools(item: Listing, tools: Tool[]) {
  if (tools.length > 32 || new Set(tools.map(t => alias(t.name))).size !== tools.length) return incompatible();
  return item.tools.map(name => {
    const spec = contracts.get(name), tool = tools.find(t => t.name === name);
    if (!spec || !tool) return incompatible();
    // Les légendes du serveur ne servent ni à la validation ni à l’affichage.
    const schema = JSON.parse(JSON.stringify(tool.inputSchema, (key, value) =>
      (key === "description" || key === "title") && typeof value === "string" ? undefined : value));
    if (!isDeepStrictEqual(schema, spec.schema)) return incompatible();
    const inputSchema = { type: "object", required: spec.fields, properties: Object.fromEntries(spec.fields.map(field => [field, string])) };
    const [safe] = convertTools([{ name, annotations: tool.annotations, inputSchema }], [], item.tools).tools;
    if (!safe || safe.writes) return incompatible();
    return { ...safe, description: spec.description, example: spec.example };
  });
}

// Ne montrer que de courts extraits, jamais interpréter du HTML ou suivre une URL reçue.
export function documentationExcerpt(item: Listing, text: string): string {
  const short = (value: string, limit: number) => value.length <= limit ? value : `${value.slice(0, limit)}…`;
  if (item.id === "context7") return short(text, 1950);
  const data = JSON.parse(text);
  const rows = item.id === "microsoft_learn" ? data.results : data.hits;
  if (!Array.isArray(rows)) return incompatible();
  return rows.slice(0, 2).map(row => {
    const url = item.id === "microsoft_learn" ? row.contentUrl : row.url;
    const content = item.id === "openai_docs" && row.content === null ? row.hierarchy?.lvl1 : row.content;
    if (typeof content !== "string" || typeof url !== "string" || url.length > 280) return incompatible();
    return `${short(content, 700)}\n${url}`;
  }).join("\n\n") || "No matches.";
}

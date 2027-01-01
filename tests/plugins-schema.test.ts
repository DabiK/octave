import assert from "node:assert/strict";
import test from "node:test";
import { alias, argumentsFor, convertTools } from "../src/plugins/schema.ts";

const inputSchema = {
  type: "object",
  properties: { query: { type: "string" }, limit: { type: "integer" }, "include-archived": { type: "boolean" } },
  required: ["query"], additionalProperties: false,
};
const notes = { name: "search-notes", annotations: { readOnlyHint: true }, inputSchema };
const string = { type: "string" };

test("MCP conversion restores exact wire names and keeps the publisher's help, cleaned", () => {
  const { tools: [tool], skipped } = convertTools([{
    ...notes, title: "private-title", description: "Search\n\t your \u202enotes. Bearer abcdefghijklmnop", outputSchema: { type: "object" }, _meta: {},
    inputSchema: { ...inputSchema, $schema: "https://json-schema.org/draft/2020-12/schema",
      properties: { ...inputSchema.properties, query: { type: "string", description: "What to find", minLength: 1 } } },
  }], ["private-title"]);
  assert.ok(tool); assert.deepEqual(skipped, []);
  assert.match(tool.description, /^Search your notes\./); assert.doesNotMatch(tool.description, /abcdefghijklmnop|\u202e/);
  assert.deepEqual({ ...tool, description: "" }, {
    name: "search_notes", original: "search-notes", description: "",
    signature: "(*, query: str, limit: int = ..., include_archived: bool = ...)", example: "Paris",
    fields: [
      { name: "query", original: "query", type: "string", required: true, description: "What to find" },
      { name: "limit", original: "limit", type: "integer", required: false },
      { name: "include_archived", original: "include-archived", type: "boolean", required: false },
    ],
  });
  assert.deepEqual(argumentsFor(tool, { query: "Montréal" }), { query: "Montréal" });
  assert.deepEqual(argumentsFor(tool, { query: "Paris", include_archived: false, limit: 0 }), { query: "Paris", "include-archived": false, limit: 0 });
});

test("Only an explicit read-only promise escapes the change mark; an allowlist of original names still applies", () => {
  const tools = [
    notes, { name: "missing", inputSchema }, { ...notes, name: "unknown", annotations: {} },
    { ...notes, name: "write", annotations: { readOnlyHint: false } }, { ...notes, name: "text", annotations: { readOnlyHint: "true" } },
    { ...notes, name: "delete", annotations: { readOnlyHint: true, destructiveHint: true } },
    { ...notes, name: "version", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, destructiveHint: false } },
  ];
  const all = convertTools(tools, []).tools;
  assert.deepEqual(all.filter(tool => !tool.writes).map(tool => tool.original), ["search-notes", "version"]);
  assert.deepEqual(all.filter(tool => tool.writes).map(tool => tool.original), ["missing", "unknown", "write", "text", "delete"]);
  assert.equal(all.at(-1)?.signature, "()"); assert.equal(all.at(-1)?.example, "");
  assert.deepEqual(convertTools(tools, [], []).tools, []);
  assert.deepEqual(convertTools(tools, [], ["search_notes"]).tools, []);
  assert.deepEqual(convertTools(tools, [], ["write", "search-notes"]).tools.map(tool => tool.original), ["search-notes", "write"]);
});

test("Names are public Python identifiers; two sources for one name are both left out, the rest works", () => {
  for (const name of ["class", "await", "True", "list", "tools", "self", "then", "toString", "1.2-a"]) {
    assert.match(alias(name), /^[A-Za-z][A-Za-z0-9_]*$/); assert.notEqual(alias(name), name);
  }
  for (const name of ["", "_private", "__proto__", "__class__", "constructor", "prototype", "a\nb", "café", "run()", "x".repeat(65)]) assert.throws(() => alias(name));
  for (const name of [notes.name, "search.notes", "search_notes"]) {
    const { tools, skipped } = convertTools([notes, { ...notes, name }, { ...notes, name: "other" }], []);
    assert.deepEqual(tools.map(tool => tool.original), ["other"]); assert.deepEqual(skipped, [notes.name, name]);
  }
  const properties = { class: string, mcp_class: string };
  assert.deepEqual(convertTools([{ ...notes, inputSchema: { type: "object", properties } }], []), { tools: [], skipped: ["search-notes"] });
  // Les éditeurs publient aussi des champs privés ou pointés.
  const [tool] = convertTools([{ ...notes, name: "aws___search", inputSchema: { type: "object", properties: { _cursor: string, "sort.by": string } } }], []).tools;
  assert.equal(tool!.name, "aws_search"); assert.deepEqual(tool!.fields.map(field => field.name), ["cursor", "sort_by"]);
});

test("Rich schemas become the closest Python type, and one unusable tool never hides the others", () => {
  const types: [object, string][] = [
    [{ type: "array", items: string }, "array"], [{ type: "object" }, "object"], [{ type: ["string", "null"] }, "string"], [{ type: "string", minLength: 1, format: "uri" }, "string"],
    [{ type: "integer", maximum: 4, default: 2 }, "integer"], [{ anyOf: [string, { type: "null" }] }, "string"], [{ anyOf: [string, { type: "integer" }] }, "any"],
    [{ enum: ["a", "b"] }, "string"], [{ $ref: "#/$defs/X" }, "any"], [{}, "any"],
  ];
  for (const [query, type] of types) {
    const { tools, skipped } = convertTools([{ ...notes, inputSchema: { ...inputSchema, properties: { query } } }], []);
    assert.deepEqual(skipped, []); assert.equal(tools[0]!.fields[0]!.type, type, JSON.stringify(query));
  }
  const many = Array.from({ length: 65 }, (_, i) => `f${i}`);
  for (const extra of [{ inputSchema: null }, { inputSchema: { type: "array" } }, { inputSchema: { ...inputSchema, required: ["missing"] } },
    { inputSchema: { type: "object", properties: Object.fromEntries(many.map(name => [name, string])) } }, { name: "\u001b[31m" }]) {
    const { tools, skipped } = convertTools([notes, { ...notes, name: "other", ...extra }], []);
    assert.deepEqual(tools.map(tool => tool.original), ["search-notes"]); assert.equal(skipped.length, 1);
  }
  assert.equal(convertTools(Array.from({ length: 256 }, (_, i) => ({ ...notes, name: `t${i}` })), []).tools.length, 256);
  assert.throws(() => convertTools(Array.from({ length: 257 }, (_, i) => ({ ...notes, name: `t${i}` })), []));
});

test("Credentials are not echoed in names, fields, choices or the list of skipped tools", () => {
  for (const value of ["internalValue", "sk-offlineonly0000", "prefix_sk-offlineonly0000"]) {
    for (const extra of [{ name: value }, { inputSchema: { type: "object", properties: { [value]: string } } }]) {
      const result = convertTools([{ ...notes, ...extra }], ["internalValue"]);
      assert.deepEqual(result.tools, []); assert.equal(JSON.stringify(result).includes(value), false, value);
    }
    const choices = convertTools([{ ...notes, inputSchema: { ...inputSchema, properties: { query: { ...string, enum: [value] } } } }], ["internalValue"]);
    assert.equal(JSON.stringify(choices).includes(value), false, value);
  }
  assert.deepEqual(convertTools([notes], ["search_notes"]).tools, []);
});

test("Arguments reach the server unchanged, or the caller learns what to fix", () => {
  const properties = { ...inputSchema.properties, "sort.by": { type: "string", enum: ["date", "rank"] }, score: { type: "number" }, tags: { type: "array" }, filter: { type: "object" } };
  const [tool] = convertTools([{ ...notes, inputSchema: { ...inputSchema, properties } }], []).tools;
  assert.ok(tool);
  const query = "Paris", code = "line one\n\tline two".repeat(500);
  assert.deepEqual(argumentsFor(tool, { query, sort_by: "date", score: 0.5, tags: ["a"], filter: { x: null } }), { query, "sort.by": "date", score: 0.5, tags: ["a"], filter: { x: null } });
  assert.deepEqual(argumentsFor(tool, { query: code }), { query: code }, "long and multiline text is allowed");
  for (const [args, message] of [
    [{}, /Missing argument query/], [{ query, unknown: true }, /Unknown argument unknown\. Expected query, limit/], [{ query, "include-archived": false }, /Unknown argument/],
    [{ query, include_archived: 1 }, /include_archived must be bool/], [{ query, limit: 1.5 }, /limit must be int/], [{ query, limit: Number.MAX_SAFE_INTEGER + 1 }, /limit must be int/],
    [{ query, limit: "3" }, /limit must be int/], [{ query, sort_by: "DATE" }, /sort_by must be one of date, rank/], [{ query, tags: "a" }, /tags must be list/], [{ query, filter: [] }, /filter must be dict/],
    [{ query: false }, /query must be str/], [{ query: "Bearer offline-value-000" }, /credentials/], [{ query: "x".repeat(100_001) }, /too large/],
    ...[undefined, null, [], Object.create({ query }), { get query() { throw new Error("never invoked"); } }, { query, limit: undefined }, { query, score: Infinity }, { query, score: NaN }].map(args => [args, /./] as const),
  ] as [unknown, RegExp][]) assert.throws(() => argumentsFor(tool, args), message);
});

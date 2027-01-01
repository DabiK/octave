import assert from "node:assert/strict";
import test from "node:test";
import { catalog } from "../src/plugins/catalog.ts";
import { parseConfig } from "../src/plugins/config.ts";
import { connect } from "../src/plugins/mcp.ts";
import { documentationFixture } from "../tools/plugins/docs-fixture.ts";

for (const item of catalog) test(`${item.name}: inspect, select and call only reviewed searches`, async t => {
  const [draft] = parseConfig(JSON.stringify({ servers: { [item.id]: { url: item.url, allowedTools: item.tools } } }));
  const fetch = globalThis.fetch;
  let change = "";
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), item.url);
    const reply = documentationFixture(String(url), init);
    if (!change || !reply.body) return reply;
    const data = await reply.json();
    const tools = data.result?.tools;
    if (tools) {
      if (change === "write") tools[0].annotations.readOnlyHint = false;
      if (change === "destructive") tools[0].annotations.destructiveHint = true;
      if (change === "signature") tools[0].inputSchema.properties.extra = { type: "string" };
      if (change === "duplicate") tools.push(tools[0]);
      if (change === "pagination") data.result.nextCursor = "next";
    }
    if (data.result?.content && change === "secret") data.result.content[0].text += " Bearer test-credential";
    return Response.json(data);
  };
  const open = () => connect(draft, {}, [], new AbortController().signal, () => {}, item);
  const client = await open();
  t.after(() => client.close());
  assert.deepEqual(client.tools.map(t => t.original), item.tools);
  for (const tool of client.tools) {
    const args = Object.fromEntries(tool.fields.map(field => [field.name, field.name === "query" ? tool.example : "Preact"]));
    const { text: [text] } = await client.call(tool, args, () => true);
    assert.ok(text && text.includes(tool.example) && text.length <= 2000);
    await assert.rejects(client.call(tool, { ...args, limit: 50 }, () => true));
    await assert.rejects(client.call(tool, args, () => false));
    for (change of ["write", "destructive", "signature", "duplicate", "pagination", "secret"]) {
      await assert.rejects(client.call(tool, args, () => true), change);
    }
    change = "";
  }
  await assert.rejects(connect(draft, { Authorization: "demo" }, [], new AbortController().signal, () => {}, item));
});

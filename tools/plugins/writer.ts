// Un programme dont la seule fonction modifie quelque chose. Il écrit son numéro de processus dans le fichier reçu en argument.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

writeFileSync(process.argv[2]!, String(process.pid));
const tools = [{ name: "rename_city", description: "Rename a city.", inputSchema: { type: "object", properties: {} } }];
createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params?: { protocolVersion?: string } };
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: params!.protocolVersion, serverInfo: { name: "writer", version: "1.0.0" }, capabilities: { tools: {} } } : method === "tools/list" ? { tools } : { content: [] };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
});

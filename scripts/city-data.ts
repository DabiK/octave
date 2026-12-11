import { writeFile } from "node:fs/promises";
import { cityData, readSessionEvents } from "../src/city-data.ts";
import { createModelAccess } from "../src/models.ts";

const [input, output, ...extra] = process.argv.slice(2);
try {
  if (!input || !output || extra.length) throw new Error("Usage : npm run city -- <dossier de session ou events.jsonl> <sortie.json>");
  const events = await readSessionEvents(input);
  const data = cityData(events);
  const model = events.findLast(event => event.type === "agent_configured" && event.agentId === "main")?.data.model ?? data.model;
  // La fenêtre ne sert qu'avec l'usage par appel ; un ancien journal (sans usage) garde son export d'origine.
  if (data.window === undefined && data.calls.some(call => call.u) && typeof model === "string" && model.includes("/")) {
    let window: number | undefined;
    try { window = createModelAccess().resolve(model, { requireAuth: false }).contextWindow; }
    catch { /* Ce modèle ne figure pas dans le catalogue local. */ }
    if (window !== undefined) Object.assign(data, { window, windowSource: "catalogue" });
  }
  await writeFile(output, JSON.stringify(data), { mode: 0o600 });
  console.log(`Ville écrite dans ${output} (${data.agents.length} agents, ${data.cells.length} cellules, ${data.calls.length} appels).`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

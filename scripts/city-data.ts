import { writeFile } from "node:fs/promises";
import { cityData, readSessionEvents } from "../src/city-data.ts";

const [input, output, ...extra] = process.argv.slice(2);
try {
  if (!input || !output || extra.length) throw new Error("Usage : npm run city -- <dossier de session ou events.jsonl> <sortie.json>");
  const data = cityData(await readSessionEvents(input));
  await writeFile(output, JSON.stringify(data), { mode: 0o600 });
  console.log(`Ville écrite dans ${output} (${data.agents.length} agents, ${data.cells.length} cellules, ${data.calls.length} appels).`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

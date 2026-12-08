/** Reproducible, bounded import: no inference and no full-corpus download. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256 } from "./inputs.ts";
import { makeQuestionPrompt, RUBRIC } from "./evaluation.ts";

export const DATASET_REVISION = "2b48e494f2c7a2f0af81aae178e05c7e1dde0fe9";
export const SELECTED_IDS = ["66eae4de5a08c7b9b35dd12d", "66ebca1e5a08c7b9b35df5e8", "66ebd22e5a08c7b9b35e0126"];
export const ROW_OFFSETS = [95, 293, 292];
export const FILTER_URL = "https://datasets-server.huggingface.co/filter?" + new URLSearchParams({
  dataset: "zai-org/LongBench-v2", config: "default", split: "train",
  where: '\"domain\"=\'Single-Document QA\' AND \"length\"=\'short\'', orderby: '\"_id\" ASC', offset: "0", length: "100",
});
export async function importLongBench(destination: string): Promise<void> {
  const rows = [], sourceRows = [];
  for (const [i, offset] of ROW_OFFSETS.entries()) {
    const url = "https://datasets-server.huggingface.co/rows?" + new URLSearchParams({
      dataset: "zai-org/LongBench-v2", config: "default", split: "train", offset: String(offset), length: "1" });
    const response = await fetch(url);
    if (!response.ok || response.headers.get("x-revision") !== DATASET_REVISION) throw new Error("Dataset revision unavailable or changed; import refused");
    const bytes = Buffer.from(await response.arrayBuffer());
    const data = JSON.parse(bytes.toString("utf8"));
    if (data.rows.length !== 1 || data.rows[0].row._id !== SELECTED_IDS[i] || !Array.isArray(data.rows[0].truncated_cells) || data.rows[0].truncated_cells.length)
      throw new Error("Selection or complete row coverage changed");
    rows.push(data.rows[0]);
    sourceRows.push({ id: SELECTED_IDS[i], offset, url, responseSha256: sha256(bytes), responseBytes: bytes.length });
  }
  const data = { rows };
  const root = resolve(destination);
  const pendingFiles = new Map<string, string>();
  const file = async (path: string, value: string) => {
    pendingFiles.set(path, value);
    return { path, sha256: sha256(value), bytes: Buffer.byteLength(value) };
  };
  const gold = { schemaVersion: 1, answers: Object.fromEntries(data.rows.map((r: any) => [r.row._id, r.row.answer])) };
  const goldRef = await file("gold.json", JSON.stringify(gold, null, 2) + "\n");
  const cases = [];
  for (const { row: r } of data.rows) {
    if (r.context.trim().split(/\s+/u).length < 8000 || r.context.trim().split(/\s+/u).length > 20000 || r.domain !== "Single-Document QA" || r.length !== "short" || !/^[A-D]$/.test(r.answer)) throw new Error("Invalid source row");
    const inputs = [await file(`${r._id}/document.txt`, r.context)];
    const question = r.question, choices = Object.fromEntries(["A", "B", "C", "D"].map(k => [k, r[`choice_${k}`]]));
    const prompt = await file(`${r._id}/prompt.txt`, makeQuestionPrompt(question, choices, inputs[0]!.path));
    cases.push({ id: r._id, domain: r.domain, subDomain: r.sub_domain, difficulty: r.difficulty, length: r.length,
      question, choices, words: r.context.trim().split(/\s+/u).length, sourceRow: sourceRows.find(x => x.id === r._id), inputs, prompt, sourceRowSha256: sha256(JSON.stringify(r)) });
  }
  const manifest = { schemaVersion: 1, id: "longbench-v2-file-agent-pilot", rubric: RUBRIC,
    source: { dataset: "zai-org/LongBench-v2", revision: DATASET_REVISION, split: "train", license: "Apache-2.0",
      url: `https://huggingface.co/datasets/zai-org/LongBench-v2/tree/${DATASET_REVISION}`, filterUrl: FILTER_URL,
      responseSha256: sha256(JSON.stringify(sourceRows)), selection: 'domain=Single-Document QA AND length=short; 8000 <= whitespace words <= 20000; order _id ASC; first admissible case per distinct sub_domain; stop at 3. Metadata audit: 74 short candidates, 62 word-admissible; no answer/difficulty filter.',
      codeRevision: "2e00731f8d0bff23dc4325161044d0ed8af94c1e" }, gold: goldRef, cases };
  const manifestBytes = JSON.stringify(manifest, null, 2) + "\n";
  // Re-import must reproduce the checked-in manifest, including every content hash.
  let previous: string | undefined;
  try { previous = await readFile(join(root, "manifest.json"), "utf8"); } catch (e: any) { if (e.code !== "ENOENT") throw e; }
  if (previous && previous !== manifestBytes) throw new Error("Imported bytes differ from existing manifest");
  for (const [path, value] of pendingFiles) {
    await mkdir(resolve(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), value);
  }
  await writeFile(join(root, "manifest.json"), manifestBytes);
  console.log(`Imported ${cases.length} fixed cases, revision ${DATASET_REVISION}; no model calls`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await importLongBench(process.argv[2] ?? "tools/bench/cases/longbench-v2");

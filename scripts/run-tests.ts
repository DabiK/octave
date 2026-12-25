import { globSync, statSync } from "node:fs";
import { run } from "node:test";
import { spec } from "node:test/reporters";

// `node --test` trie les fichiers par nom : les plus longs partaient en dernier et finissaient seuls. Leur taille donne un ordre suffisant.
const files = globSync(process.argv.slice(2)).map(file => ({ file, size: statSync(file).size })).sort((a, b) => b.size - a.size).map(({ file }) => file);
if (!files.length) throw new Error("No test file found.");
// Comme `node --test`, un lanceur arrêté emporte les fichiers en cours.
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
run({ files, concurrency: true, signal: stop.signal }).on("test:summary", ({ success }) => { if (!success) process.exitCode = 1; }).compose(spec).pipe(process.stdout);

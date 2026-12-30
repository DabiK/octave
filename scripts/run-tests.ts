import { globSync, statSync } from "node:fs";
import { run } from "node:test";
import { spec } from "node:test/reporters";

// `node --test` trie les fichiers par nom : les plus longs partaient en dernier et finissaient seuls. Leur taille donne un ordre suffisant.
const files = globSync(process.argv.slice(2)).map(file => ({ file, size: statSync(file).size })).sort((a, b) => b.size - a.size).map(({ file }) => file);
if (!files.length) throw new Error("No test file found.");
// Les tests décrivent des machines sans accès : une clé du shell n'y ouvre pas de fournisseur.
for (const name of ["ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "MISTRAL_API_KEY",
  "DEEPSEEK_API_KEY", "GROQ_API_KEY", "CEREBRAS_API_KEY", "FIREWORKS_API_KEY", "HF_TOKEN", "AI_GATEWAY_API_KEY", "MOONSHOT_API_KEY", "KIMI_API_KEY", "MINIMAX_API_KEY", "ZAI_API_KEY", "XIAOMI_API_KEY", "OPENCODE_ZEN_API_KEY",
  "OLLAMA_HOST", "OCTAVE_OLLAMA_CONTEXT"]) delete process.env[name];
// Comme `node --test`, un lanceur arrêté emporte les fichiers en cours.
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
run({ files, concurrency: true, signal: stop.signal }).on("test:summary", ({ success }) => { if (!success) process.exitCode = 1; }).compose(spec).pipe(process.stdout);

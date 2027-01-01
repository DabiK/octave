// Essai réel, hors des tests : vrais paquets, vrais serveurs, réseau ouvert. Profil et coffre jetables, aucun compte, aucun modèle.
// node tools/plugins/live.ts [nom…]
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askBots, managePlugins } from "../../gui/server/service-client.ts";
import { readPaste, renamed } from "../../src/plugins/paste.ts";
import { offlineProfile } from "./profile.ts";

const work = mkdtempSync(join(tmpdir(), "octave-live-")), repository = join(work, "depot");
mkdirSync(repository);
writeFileSync(join(work, "bonjour.txt"), "Bonjour depuis Octave\n");
const git = (...args: string[]) => execFileSync("git", ["-C", repository, ...args], { stdio: "ignore" });
git("init", "-q"); writeFileSync(join(repository, "a.txt"), "a\n"); git("add", "."); git("-c", "user.name=Essai", "-c", "user.email=essai@example.invalid", "commit", "-qm", "premier essai");

interface Trial { paste: string; /** Outil d'origine, arguments, texte attendu. */ call?: [string, Record<string, unknown>, RegExp]; bindings?: Record<string, string> }
const page = "data:text/html,<title>Essai</title><h1>Bonjour Octave</h1>";
const trials: Record<string, Trial> = {
  filesystem: { paste: `npx -y @modelcontextprotocol/server-filesystem ${work}`, call: ["read_text_file", { path: join(work, "bonjour.txt") }, /Bonjour depuis Octave/] },
  memory: { paste: `MEMORY_FILE_PATH=${join(work, "memoire.json")} npx -y @modelcontextprotocol/server-memory`, call: ["read_graph", {}, /entities/] },
  sequential: { paste: "npx -y @modelcontextprotocol/server-sequential-thinking", call: ["sequentialthinking", { thought: "Essai", nextThoughtNeeded: false, thoughtNumber: 1, totalThoughts: 1 }, /thoughtNumber/] },
  everything: { paste: "npx -y @modelcontextprotocol/server-everything", call: ["get-tiny-image", {}, /image/] },
  playwright: { paste: "npx @playwright/mcp@latest --headless --isolated", call: ["browser_navigate", { url: page }, /Essai/] },
  chrome: { paste: "npx -y chrome-devtools-mcp@latest --headless --isolated", call: ["new_page", { url: page }, /data:text/] },
  fetch: { paste: "uvx mcp-server-fetch", call: ["fetch", { url: "https://example.com" }, /documentation|illustrative|domain/i] },
  git: { paste: `uvx mcp-server-git --repository ${repository}`, call: ["git_log", { repo_path: repository }, /premier essai/] },
  time: { paste: "uvx mcp-server-time", call: ["get_current_time", { timezone: "Europe/Paris" }, /Paris/] },
  duckduckgo: { paste: "uvx duckduckgo-mcp-server", call: ["search", { query: "Model Context Protocol" }, /\w/] },
  pubmed: { paste: "npx -y @cyanheads/pubmed-mcp-server", call: ["pubmed_search_articles", { query: "crispr", maxResults: 1 }, /\d{6}/] },
  arxiv: { paste: "uvx arxiv-mcp-server", call: ["search_papers", { query: "attention", max_results: 1 }, /\w/] },
  "context7-local": { paste: "claude mcp add context7 -- npx -y @upstash/context7-mcp", call: ["resolve-library-id", { query: "hooks", libraryName: "react" }, /react/i] },
  context7: { paste: "claude mcp add --transport http context7 https://mcp.context7.com/mcp", call: ["query-docs", { libraryId: "/facebook/react", query: "useEffect cleanup" }, /useEffect/] },
  deepwiki: { paste: "https://mcp.deepwiki.com/mcp", call: ["read_wiki_structure", { repoName: "facebook/react" }, /\w/] },
  microsoft: { paste: "https://learn.microsoft.com/api/mcp", call: ["microsoft_docs_search", { query: "Azure Functions" }, /Azure/] },
  huggingface: { paste: "https://huggingface.co/mcp", call: ["hub_repo_details", { repo_ids: ["openai/whisper-large-v3"] }, /whisper/i] },
  exa: { paste: "https://mcp.exa.ai/mcp", call: ["web_search_exa", { query: "Model Context Protocol", objective: "Find the official site" }, /\w/] },
  cloudflare: { paste: "https://docs.mcp.cloudflare.com/mcp", call: ["search_cloudflare_documentation", { query: "Workers KV" }, /KV/] },
  aws: { paste: "https://knowledge-mcp.global.api.aws", call: ["aws___search_documentation", { search_phrase: "S3 versioning" }, /S3/i] },
  grep: { paste: "https://mcp.grep.app", call: ["searchGitHub", { query: "StreamableHTTPClientTransport" }, /github/i] },
  openai: { paste: "https://developers.openai.com/mcp", call: ["search_openai_docs", { query: "Responses API" }, /\w/] },
  brave: { paste: '"brave-search": { "command": "npx", "args": ["-y", "@brave/brave-search-mcp-server"], "env": { "BRAVE_API_KEY": "YOUR_API_KEY_HERE" } }', bindings: { "env:BRAVE_API_KEY": "fictif-pas-une-cle" } },
  docker: { paste: "docker run -i --rm mcp/time", call: ["get_current_time", { timezone: "Europe/Paris" }, /Paris/] },
  linear: { paste: "https://mcp.linear.app/mcp" }, notion: { paste: "https://mcp.notion.com/mcp" }, sentry: { paste: "https://mcp.sentry.dev/mcp" },
  github: { paste: "https://api.githubcopilot.com/mcp/" }, figma: { paste: "https://mcp.figma.com/mcp" }, stripe: { paste: "https://mcp.stripe.com" },
  vercel: { paste: "https://mcp.vercel.com" }, supabase: { paste: "https://mcp.supabase.com/mcp" }, atlassian: { paste: "https://mcp.atlassian.com/v2/mcp" },
};

const session = randomUUID(), profile = await offlineProfile(undefined, () => [session]);
const only = process.argv.slice(2), bot = "profile" as const;
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
const chosen = Object.entries(trials).filter(([name]) => !only.length || only.includes(name));
const ids = new Map<string, string>();

async function attempt(name: string, trial: Trial): Promise<string> {
  const row = [name.padEnd(15)], start = Date.now(), seconds = () => `${((Date.now() - start) / 1000).toFixed(1)} s`;
  try {
    const added = (await managePlugins(profile.info, { action: "plugins", bot })).plugins.find(p => p.id === ids.get(name));
    if (!added) throw new Error("collage non reconnu");
    if (added.blocked !== undefined) throw new Error(`bloqué : ${added.blocked}`);
    const missing = added.mcp!.missing!.filter(key => !trial.bindings?.[key]);
    if (missing.length) throw new Error(`valeurs demandées : ${missing.join(", ")}`);
    let { plugin } = await managePlugins(profile.info, { action: "plugin-connect", bot, plugin: added.id, revision: added.revision!, consent: true, bindings: trial.bindings, session: "all" });
    const tools = plugin.mcp!.tools!, writes = tools.filter(tool => tool.writes).length;
    row.push(`${plugin.id} ${plugin.mcp!.version ?? ""}`.padEnd(34), `${tools.length - writes} lecture, ${writes} à choisir${plugin.mcp!.skipped ? `, ignorés : ${plugin.mcp!.skipped.join(", ")}` : ""}`.padEnd(28), seconds().padStart(7));
    if (!trial.call) return [...row, "connecté"].join("  ");
    const [original, args, expected] = trial.call, wanted = tools.find(tool => tool.original === original);
    if (!wanted) throw new Error(`outil ${original} absent : ${tools.slice(0, 12).map(tool => tool.original).join(", ")}`);
    // Cocher une fonction qui peut modifier quelque chose se fait seulement par le canal de la page.
    if (!plugin.mcp!.selected?.includes(wanted.name)) await profile.local.request({ action: "plugin-connect", bot, plugin: plugin.id, revision: plugin.revision!, consent: true, session: "all", tools: [...plugin.mcp!.selected ?? [], wanted.name] });
    const use = { bot, session, plugin: plugin.id }, tool = (await askBots(profile.info, { action: "plugin-tools", ...use })).tools.find(item => item.original === original)!;
    const begun = Date.now(), { result } = await askBots(profile.info, { action: "plugin-call", ...use, tool: tool.name, revision: tool.revision!, args }), took = Date.now() - begun;
    const text = result.text?.join("\n") ?? "", fine = expected.test(text);
    row.push(`${fine ? "APPEL OK" : "RÉPONSE INATTENDUE"} ${took} ms, ${text.length} car.${result.images ? `, ${result.images.length} image` : ""}${fine ? "" : ` : ${text.slice(0, 160)}`}`);
  } catch (error) {
    // Seule la découverte est essayée : s'inscrire chez l'éditeur et se connecter reviennent à la personne.
    const waiting = (await managePlugins(profile.info, { action: "plugins", bot })).plugins.find(p => p.id === ids.get(name))?.mcp?.signIn;
    row.push(waiting ? `COMPTE ${seconds()} : ${waiting.key ? "clé demandée par" : "connexion proposée sur"} ${waiting.host}` : `ÉCHEC ${seconds()} : ${reason(error)}`);
  }
  return row.join("  ");
}

try {
  // Les ajouts se suivent, les connexions partent six par six : la machine reste disponible.
  for (const [name, trial] of chosen) {
    const [pasted] = readPaste(trial.paste);
    if (!pasted) continue;
    const item = renamed({ ...pasted }, id => [...ids.values()].includes(id));
    await managePlugins(profile.info, { action: "plugin-import", bot, json: item.json });
    ids.set(name, item.name.replace(/[.-]/g, "_"));
  }
  const queue = [...chosen];
  await Promise.all(Array.from({ length: 6 }, async () => { for (let next = queue.shift(); next; next = queue.shift()) console.log(await attempt(...next)); }));
} finally { await profile.close(); rmSync(work, { recursive: true, force: true }); }

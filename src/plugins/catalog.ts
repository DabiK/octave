// Les seuls ajouts publics proposés. Le profil et l’interface partagent les mêmes destinations.
export const categories = ["All", "Productivity", "Development", "Research", "Data"] as const;
export type Documentation = "context7" | "microsoft_learn" | "openai_docs";
export interface Listing {
  id: Documentation; name: string; publisher: string; category: Exclude<typeof categories[number], "All">;
  description: string; source: string; url: string; tools: string[];
}
export const catalog: Listing[] = [
  { id: "context7", name: "Context7", publisher: "Upstash", category: "Development",
    description: "Find a library and see how to use it with up-to-date code examples.",
    source: "https://github.com/upstash/context7", url: "https://mcp.context7.com/mcp", tools: ["resolve-library-id", "query-docs"] },
  { id: "microsoft_learn", name: "Microsoft Learn", publisher: "Microsoft", category: "Development",
    description: "Find setup guides and troubleshooting tips for Azure, .NET and Windows.",
    source: "https://learn.microsoft.com/en-us/training/support/mcp", url: "https://learn.microsoft.com/api/mcp", tools: ["microsoft_docs_search"] },
  { id: "openai_docs", name: "OpenAI Docs", publisher: "OpenAI", category: "Development",
    description: "Look up API options and examples without running a model.",
    source: "https://developers.openai.com/learn/docs-mcp", url: "https://developers.openai.com/mcp", tools: ["search_openai_docs"] },
];

// Les connexions authentifiées ont leur propre contrôle d’accès, jamais addPublic.
export const discover = [...catalog, {
  id: "jira", name: "Jira Cloud", publisher: "Atlassian", category: "Productivity",
  description: "Find your open issues and read a ticket by key. One site, read only.",
  source: "https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/",
} as const];

/** Serveurs courants, ajoutés comme si la personne collait ce que l’éditeur publie. Même vérification, aucun droit de plus. */
export interface Popular {
  id: string; name: string; publisher: string; category: Listing["category"]; description: string; source: string; paste: string;
  /** Ce que la personne doit avoir sous la main. */ needs: "account" | "key" | "computer" | "nothing";
  /** Une première demande, telle qu’on l’écrit dans une session. */ ask: string;
  /** Noms d’origine des fonctions que cette demande exige et qui restent éteintes tant que la personne ne les choisit pas. */ asks?: string[];
}
const entry = (name: string, server: object) => JSON.stringify({ mcpServers: { [name]: server } });
export const popular: Popular[] = [
  { id: "linear", name: "Linear", publisher: "Linear", category: "Productivity", needs: "account", description: "Find and update issues, projects and team priorities.", ask: "Which of my Linear issues are due this week?",
    source: "https://linear.app/docs/mcp", paste: entry("linear", { url: "https://mcp.linear.app/mcp" }) },
  { id: "notion", name: "Notion", publisher: "Notion", category: "Productivity", needs: "account", description: "Search a workspace and update pages and databases.", ask: "Find the latest meeting notes in my Notion workspace.",
    source: "https://developers.notion.com/guides/mcp/overview", paste: entry("notion", { url: "https://mcp.notion.com/mcp" }) },
  { id: "sentry", name: "Sentry", publisher: "Sentry", category: "Development", needs: "account", description: "Investigate errors, inspect issues and manage projects.", ask: "Which Sentry errors appeared most this week?",
    source: "https://mcp.sentry.dev/", paste: entry("sentry", { url: "https://mcp.sentry.dev/mcp" }) },
  { id: "chrome_devtools", name: "Chrome DevTools", publisher: "Chrome DevTools", category: "Development", needs: "computer", description: "Inspect live pages, network activity and performance.", ask: "Open example.com in Chrome and list what it loads.", asks: ["navigate_page"],
    source: "https://github.com/ChromeDevTools/chrome-devtools-mcp", paste: entry("chrome-devtools", { command: "npx", args: ["-y", "chrome-devtools-mcp@latest"] }) },
  { id: "playwright", name: "Playwright", publisher: "Microsoft", category: "Development", needs: "computer", description: "Open pages in a browser, click, type and check what happens.", ask: "Open example.com in a browser and describe the page.", asks: ["browser_navigate"],
    source: "https://github.com/microsoft/playwright-mcp", paste: entry("playwright", { command: "npx", args: ["-y", "@playwright/mcp@latest"] }) },
  { id: "cloudflare_docs", name: "Cloudflare Docs", publisher: "Cloudflare", category: "Development", needs: "nothing", description: "Search guides for Workers, storage, DNS and security.", ask: "How do I cache API responses in a Cloudflare Worker?",
    source: "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/", paste: entry("cloudflare-docs", { url: "https://docs.mcp.cloudflare.com/mcp" }) },
  { id: "aws_knowledge", name: "AWS Knowledge", publisher: "AWS", category: "Development", needs: "nothing", description: "Search AWS guides, regional availability and best practices.", ask: "Which AWS regions offer Lambda with arm64?",
    source: "https://awslabs.github.io/mcp/servers/aws-knowledge-mcp-server", paste: entry("aws-knowledge", { url: "https://knowledge-mcp.global.api.aws" }) },
  { id: "exa", name: "Exa", publisher: "Exa", category: "Research", needs: "nothing", description: "Search the web and read the pages it finds.", ask: "Find recent articles on battery recycling and summarize them.",
    source: "https://github.com/exa-labs/exa-mcp-server", paste: entry("exa", { url: "https://mcp.exa.ai/mcp" }) },
  { id: "brave_search", name: "Brave Search", publisher: "Brave", category: "Research", needs: "key", description: "Search the web, news and images.", ask: "Search the web for the latest Node.js release notes.",
    source: "https://github.com/brave/brave-search-mcp-server", paste: entry("brave-search", { command: "npx", args: ["-y", "@brave/brave-search-mcp-server"], env: { BRAVE_API_KEY: "" } }) },
  { id: "pubmed", name: "PubMed", publisher: "cyanheads", category: "Research", needs: "computer", description: "Find medical articles, abstracts and citations.", ask: "Find recent reviews on sleep and memory in PubMed.",
    source: "https://github.com/cyanheads/pubmed-mcp-server", paste: entry("pubmed", { command: "npx", args: ["-y", "@cyanheads/pubmed-mcp-server"] }) },
  { id: "arxiv", name: "arXiv", publisher: "blazickjp", category: "Research", needs: "computer", description: "Find papers, read abstracts and follow citations.", ask: "Find recent arXiv papers on protein folding.",
    source: "https://github.com/blazickjp/arxiv-mcp-server", paste: entry("arxiv", { command: "uvx", args: ["arxiv-mcp-server"] }) },
  { id: "hugging_face", name: "Hugging Face", publisher: "Hugging Face", category: "Data", needs: "nothing", description: "Look up models and datasets, and read their files.", ask: "What can the openai/whisper-large-v3 model on Hugging Face do, and under which license?",
    source: "https://huggingface.co/docs/hub/agents-mcp", paste: entry("hugging-face", { url: "https://huggingface.co/mcp" }) },
];

/** Le nom affiché vient de l’adresse ou du programme, jamais du nom choisi dans un fichier importé. */
const known = new Map(popular.map(({ name, paste }) => {
  const server = Object.values(JSON.parse(paste).mcpServers)[0] as { url?: string; command?: string; args?: string[] };
  return [server.url ? new URL(server.url).href : [server.command, ...server.args!].join(" "), name] as const;
}));
export const knownName = ({ url, command, args }: { url?: string; command?: string; args: string[] }) => known.get(url ? URL.canParse(url) ? new URL(url).href : url : [command, ...args].join(" "));

/** Une demande n’est proposée que si les fonctions allumées la permettent. `lacking` : celles qu’il reste à choisir. */
export function readiness<T extends { name: string; original: string }>(tools: T[], selected: string[], asks: string[] = []) {
  const needed = asks.map(name => tools.find(tool => tool.original === name));
  return { possible: needed.every(tool => tool && selected.includes(tool.name)), lacking: needed.filter((tool): tool is T => !!tool && !selected.includes(tool.name)) };
}

// Les deux outils intégrés restent configurables dans les options avancées, hors de Discover.
export const installable = new Set(["gmail", "notes", ...discover.map(item => item.id)]);

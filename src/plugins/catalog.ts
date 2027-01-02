// Les seuls ajouts publics proposés. Le profil et l’interface partagent les mêmes destinations.
import { gmailLogo, type Logo } from "../connectors/logos.ts";
import { calendar, drive, gmail, type GoogleService } from "./google.ts";
import { arxivLogo, calendarLogo, chromeLogo, driveLogo, githubLogo, jiraLogo, linearLogo, notionLogo, pubmedLogo, sentryLogo, supabaseLogo } from "./logos.ts";

export type Documentation = "context7" | "microsoft_learn" | "openai_docs";
interface Card { id: string; name: string; publisher: string; description: string; source: string; /** Absent : la page dessine le sien, ou l’initiale. */ logo?: Logo }
export interface Listing extends Card { id: Documentation; url: string; tools: string[] }
/** Recherches documentaires, avec leur adaptateur. Celles que Discover ne propose plus restent ici : déjà ajoutées, elles doivent revenir. */
export const catalog: Listing[] = [
  { id: "context7", name: "Context7", publisher: "Upstash", description: "Up-to-date docs for any library.",
    source: "https://github.com/upstash/context7", url: "https://mcp.context7.com/mcp", tools: ["resolve-library-id", "query-docs"] },
  { id: "microsoft_learn", name: "Microsoft Learn", publisher: "Microsoft", description: "Guides for Azure, .NET and Windows.",
    source: "https://learn.microsoft.com/en-us/training/support/mcp", url: "https://learn.microsoft.com/api/mcp", tools: ["microsoft_docs_search"] },
  { id: "openai_docs", name: "OpenAI Docs", publisher: "OpenAI", description: "API options and examples.",
    source: "https://developers.openai.com/learn/docs-mcp", url: "https://developers.openai.com/mcp", tools: ["search_openai_docs"] },
];

// Les connexions authentifiées ont leur propre contrôle d’accès, jamais addPublic.
const context7 = catalog[0]!, jira = {
  id: "jira", name: "Jira Cloud", publisher: "Atlassian", description: "Find your open issues and read a ticket.", logo: jiraLogo,
  source: "https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/",
} satisfies Card;
export const discover = [context7, jira];

/** Serveurs courants, ajoutés comme si la personne collait ce que l’éditeur publie. Même vérification, aucun droit de plus. */
export interface Popular extends Card {
  paste: string;
  /** Ce que la personne doit avoir sous la main. */ needs: "account" | "key" | "computer" | "nothing";
  /** Où créer cette clé, sur le site de l’éditeur. */ keyPage?: string;
  /** Une première demande, telle qu’on l’écrit dans une session. */ ask: string;
  /** Nom de l’entrée, quand celui de la fiche est déjà pris. */ key?: string;
  /** Service de Google : proposé seulement si Octave a son app. Ce que l’accès permet, dit juste avant la page de Google. */ google?: string;
  /** Noms d’origine des fonctions que cette demande exige et qui restent éteintes tant que la personne ne les choisit pas. */ asks?: string[];
}
const entry = (name: string, server: object) => JSON.stringify({ mcpServers: { [name]: server } });
/** Google exige de dire, juste avant son accord, ce que deviennent les données lues. */
const google = (key: string, { url, tools }: GoogleService, about: string) => ({ key, publisher: "Google", needs: "account" as const, google: about, paste: entry(key, { url, allowedTools: tools }) });
const mail: Popular = { id: "google_gmail", name: "Gmail", logo: gmailLogo, description: "Search and read your mail, prepare drafts.", ask: "Which emails from this week still need a reply from me?",
  source: "https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server", ...google("google-gmail", gmail, "Octave can search and read your mail. It prepares drafts only if you turn that on, and has no function to send.") };
const files: Popular = { id: "google_drive", name: "Google Drive", logo: driveLogo, description: "Find your files and read them.", ask: "Find the last document I edited in Google Drive and summarize it.",
  source: "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server", ...google("google-drive", drive, "Octave can find and read every file you can open in Drive. It cannot change, share or delete any.") };
const agenda: Popular = { id: "google_calendar", name: "Google Calendar", logo: calendarLogo, description: "See your calendars and your events.", ask: "What is on my calendar for the next three days?",
  source: "https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server", ...google("google-calendar", calendar, "Octave can see your calendars and your events. It cannot create or change any.") };
const linear: Popular = { id: "linear", name: "Linear", publisher: "Linear", logo: linearLogo, needs: "account", description: "Find and update issues and projects.", ask: "Which of my Linear issues are due this week?",
  source: "https://linear.app/docs/mcp", paste: entry("linear", { url: "https://mcp.linear.app/mcp" }) };
const notion: Popular = { id: "notion", name: "Notion", publisher: "Notion", logo: notionLogo, needs: "account", description: "Search your workspace and update pages.", ask: "Find the latest meeting notes in my Notion workspace.",
  source: "https://developers.notion.com/guides/mcp/overview", paste: entry("notion", { url: "https://mcp.notion.com/mcp" }) };
const github: Popular = { id: "github", name: "GitHub", publisher: "GitHub", logo: githubLogo, needs: "key", description: "Read code, pull requests and issues.", ask: "Which pull requests are waiting for my review on GitHub?",
  keyPage: "https://github.com/settings/personal-access-tokens/new",
  source: "https://github.com/github/github-mcp-server", paste: entry("github", { url: "https://api.githubcopilot.com/mcp/" }) };
const sentry: Popular = { id: "sentry", name: "Sentry", publisher: "Sentry", logo: sentryLogo, needs: "account", description: "Investigate errors and their causes.", ask: "Which Sentry errors appeared most this week?",
  source: "https://mcp.sentry.dev/", paste: entry("sentry", { url: "https://mcp.sentry.dev/mcp" }) };
const supabase: Popular = { id: "supabase", name: "Supabase", publisher: "Supabase", logo: supabaseLogo, needs: "account", description: "Explore your database and its logs.", ask: "Which tables does my Supabase project have?",
  source: "https://supabase.com/docs/guides/getting-started/mcp", paste: entry("supabase", { url: "https://mcp.supabase.com/mcp" }) };
const playwright: Popular = { id: "playwright", name: "Playwright", publisher: "Microsoft", needs: "computer", description: "Open pages, click, type and check.", ask: "Open example.com in a browser and describe the page.", asks: ["browser_navigate"],
  source: "https://github.com/microsoft/playwright-mcp", paste: entry("playwright", { command: "npx", args: ["-y", "@playwright/mcp@latest"] }) };
const chrome: Popular = { id: "chrome_devtools", name: "Chrome DevTools", publisher: "Google", logo: chromeLogo, needs: "computer", description: "Inspect a page, its network and speed.", ask: "Open example.com in Chrome and list what it loads.", asks: ["navigate_page"],
  source: "https://github.com/ChromeDevTools/chrome-devtools-mcp", paste: entry("chrome-devtools", { command: "npx", args: ["-y", "chrome-devtools-mcp@latest"] }) };
const exa: Popular = { id: "exa", name: "Exa", publisher: "Exa", needs: "nothing", description: "Search the web and read what it finds.", ask: "Find recent articles on battery recycling and summarize them.",
  source: "https://github.com/exa-labs/exa-mcp-server", paste: entry("exa", { url: "https://mcp.exa.ai/mcp" }) };
const pubmed: Popular = { id: "pubmed", name: "PubMed", publisher: "cyanheads", logo: pubmedLogo, needs: "computer", description: "Medical articles, abstracts, citations.", ask: "Find recent reviews on sleep and memory in PubMed.",
  source: "https://github.com/cyanheads/pubmed-mcp-server", paste: entry("pubmed", { command: "npx", args: ["-y", "@cyanheads/pubmed-mcp-server"] }) };
const arxiv: Popular = { id: "arxiv", name: "arXiv", publisher: "blazickjp", logo: arxivLogo, needs: "computer", description: "Papers, abstracts and their citations.", ask: "Find recent arXiv papers on protein folding.",
  source: "https://github.com/blazickjp/arxiv-mcp-server", paste: entry("arxiv", { command: "uvx", args: ["arxiv-mcp-server"] }) };
export const popular = [mail, files, agenda, linear, notion, github, sentry, supabase, playwright, chrome, exa, pubmed, arxiv];

/** Ce que Discover montre, dans cet ordre : une carte par besoin, et seulement ce qu’Octave sait connecter. */
export type Offer = Popular | (typeof discover)[number];
export const shelves: { title: string; items: Offer[] }[] = [
  { title: "Google", items: [mail, files, agenda] },
  { title: "Projects", items: [linear, notion, jira] },
  { title: "Code", items: [github, context7, sentry, supabase] },
  { title: "Web", items: [playwright, chrome, exa] },
  { title: "Research", items: [pubmed, arxiv] },
];

type Target = { url?: string; command?: string; args: string[] };
const place = ({ url, command, args }: Target) => url ? URL.canParse(url) ? new URL(url).href : url : [command, ...args].join(" ");
const known = new Map(popular.map(item => { const { args = [], ...server } = Object.values(JSON.parse(item.paste).mcpServers)[0] as Partial<Target>; return [place({ ...server, args }), item] as const; }));
/** Retirés de Discover. Ceux qui les ont ajoutés les retrouvent sous leur nom. */
const former = new Map([
  ["https://docs.mcp.cloudflare.com/mcp", "Cloudflare Docs"], ["https://knowledge-mcp.global.api.aws/", "AWS Knowledge"], ["https://huggingface.co/mcp", "Hugging Face"],
  ["npx -y @brave/brave-search-mcp-server", "Brave Search"],
]);
/** Le nom et le logo viennent de l’adresse ou du programme, jamais du nom choisi dans un fichier importé. */
export const knownItem = (target: Target) => known.get(place(target));
export const knownName = (target: Target) => knownItem(target)?.name ?? former.get(place(target));

/** Une demande n’est proposée que si les fonctions allumées la permettent. `lacking` : celles qu’il reste à choisir. */
export function readiness<T extends { name: string; original: string }>(tools: T[], selected: string[], asks: string[] = []) {
  const needed = asks.map(name => tools.find(tool => tool.original === name));
  return { possible: needed.every(tool => tool && selected.includes(tool.name)), lacking: needed.filter((tool): tool is T => !!tool && !selected.includes(tool.name)) };
}

// Les deux outils intégrés restent configurables dans les options avancées, hors de Discover.
export const installable = new Set(["gmail", "notes", "jira", ...catalog.map(item => item.id)]);

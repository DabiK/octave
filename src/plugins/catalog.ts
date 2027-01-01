// Les seuls ajouts publics proposés. Le profil et l’interface partagent les mêmes destinations.
export const categories = ["All", "Productivity", "Development", "Design", "Data", "Other"] as const;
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

// Les deux outils intégrés restent configurables dans les options avancées, hors de Discover.
export const installable = new Set(["gmail", "notes", ...discover.map(item => item.id)]);

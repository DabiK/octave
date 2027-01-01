// Chargé uniquement pour une connexion Atlassian. Les noms, schémas publics et requêtes
// appartiennent à Octave. Ni execute*, ni discover, ni outil choisi par le serveur.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema, ListToolsResultSchema, ToolListChangedNotificationSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { addSecretVariants, maskCredentialPatterns } from "../secrets.ts";
import { pinned, type Credentials, type Provider } from "./oauth.ts";
import { fingerprint } from "./saved.ts";

const issuer = "https://auth.atlassian.com/VCeDsk8ZHncYF1g234fKtc4lNipbBhu3";
export const atlassian: Provider = {
  issuer, resource: "https://mcp.atlassian.com/v2/mcp", registration: `${issuer}/dcr/register`,
  authorization: "https://auth.atlassian.com/authorize", token: "https://auth.atlassian.com/oauth/token",
  revocation: "https://auth.atlassian.com/oauth/revoke",
  scopes: ["read:me", "read:account", "offline_access", "read:jira:agent-interface", "search:jira:agent-interface"],
};
const sites = "getAccessibleAtlassianResources", user = "atlassianUserInfo";
const search = "searchJiraIssuesUsingJql", issue = "getJiraIssue";
const jql = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
export interface Identity { cloudId: string; site: string; account: string; name: string; schema: string }
export type Read = { key?: string };
function check(ok: unknown): asserts ok { if (!ok) throw new Error("Unexpected Jira response."); }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

// Ne compiler aucun schéma distant. Vérifier uniquement le sous-ensemble effectivement envoyé.
function contract(tools: Tool[], name: string, input: Record<string, unknown>) {
  const matches = tools.filter(t => t.name === name), tool = matches[0];
  check(matches.length === 1 && tool && tool.annotations?.destructiveHint !== true && tool.annotations?.readOnlyHint !== false);
  const { properties, required } = tool.inputSchema;
  check(!required || required.every(field => Object.hasOwn(input, field)));
  for (const [key, value] of Object.entries(input)) {
    const field = properties?.[key];
    check(object(field));
    const type = Array.isArray(value) ? "array" : typeof value;
    check(field.type === type || type === "number" && field.type === "integer" || Array.isArray(field.type) && field.type.includes(type));
  }
  return tool.inputSchema;
}
function identity(resources: unknown, info: unknown, schema: string): Identity {
  const list = object(resources) ? resources.resources ?? resources.sites ?? resources.data ?? resources.result : resources;
  check(Array.isArray(list) && list.length === 1 && object(list[0]) && object(info));
  const site = list[0].url, cloudId = list[0].id ?? list[0].cloudId;
  check(typeof site === "string" && /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net\/?$/i.test(site) &&
    typeof cloudId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(cloudId));
  const account = info.account_id ?? info.accountId, name = info.name ?? info.displayName;
  check(typeof account === "string" && /^[\w:.-]{1,160}$/.test(account) && typeof name === "string" && name.trim() && name.length <= 128);
  return { site: new URL(site).hostname, cloudId, account, name, schema };
}

// REST-shaped fields or flat issues. Never forward a whole response or arbitrary metadata.
function project(value: unknown, requested?: string) {
  check(object(value));
  const key = value.key ?? value.issueKey, fields = object(value.fields) ? value.fields : value;
  check(typeof key === "string" && /^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,17}$/.test(key) && (!requested || key === requested));
  const { summary, updated, description } = fields;
  const status = object(fields.status) ? fields.status.name : fields.status;
  check(typeof summary === "string" && summary.trim() && summary.length <= 1000);
  const lines = [`${key} · ${summary}`];
  if (typeof status === "string" && status.length <= 160) lines.push(status);
  if (typeof updated === "string" && updated.length <= 64) lines.push(updated);
  if (requested && description) {
    // Markdown or Atlassian Document Format. Ignore marks, media and embedded attributes.
    const text: string[] = [];
    function collect(node: unknown, depth: number) {
      check(object(node) && depth < 32);
      if (node.type === "text" && typeof node.text === "string") text.push(node.text);
      if (Array.isArray(node.content)) for (const child of node.content) collect(child, depth + 1);
      if (node.type === "paragraph" || node.type === "hardBreak") text.push("\n");
    }
    if (typeof description === "string") text.push(description);
    else { check(object(description) && description.type === "doc"); collect(description, 0); }
    lines.push(text.join("").trim());
  }
  return lines.join("\n");
}

/** A fresh, bounded transport also prevents a token/session crossing a refresh or a re-connect. */
export async function readJira(c: Credentials, signal: AbortSignal, expected?: Identity, read?: Read, current = () => true) {
  check(c.issuer === atlassian.issuer && c.resource === atlassian.resource);
  const privateValues = addSecretVariants([], [c.access, c.refresh]);
  const safe = (text: string) => {
    check(!privateValues.some(v => text.includes(v)) && maskCredentialPatterns(text) === text &&
      !/[\p{Cf}\p{Cs}\x00-\x08\x0b-\x1f\x7f-\x9f]/u.test(text)); return text;
  };
  const changed = new AbortController();
  const stop = AbortSignal.any([signal, changed.signal, AbortSignal.timeout(25_000)]);
  const client = new Client({ name: "octave", version: "1" });
  const request = pinned(atlassian.resource, stop, 512 * 1024);
  const transport = new StreamableHTTPClientTransport(new URL(atlassian.resource), {
    requestInit: { headers: { Authorization: `Bearer ${c.access}` } },
    fetch: async (url, init) => { check(current()); return request(url, init); },
    reconnectionOptions: { initialReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1, maxReconnectionDelay: 1000, maxRetries: 0 },
  });
  const options = { signal: stop, timeout: 12000 };
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => changed.abort());
  try {
    await client.connect(transport, options);
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.request({ method: "tools/list", params: { cursor } }, ListToolsResultSchema, options);
      check(page.tools.length && tools.length + page.tools.length <= 128);
      tools.push(...page.tools); cursor = page.nextCursor;
    } while (cursor);
    const query = { jql, fields: read ? ["summary", "status", "updated"] : ["summary"], maxResults: read ? 10 : 1 };
    const fields = tools.find(tool => tool.name === issue)?.inputSchema.properties?.fields;
    const detail = object(fields) && fields.type === "array" ? { fields: ["summary", "description", "status", "updated"] } : {};
    const schema = fingerprint([contract(tools, sites, {}), contract(tools, user, {}),
      contract(tools, search, { cloudId: "", ...query }), contract(tools, issue, { cloudId: "", issueIdOrKey: "", ...detail })]);
    check(!expected || schema === expected.schema);
    async function call(name: string, args: Record<string, unknown>) {
      stop.throwIfAborted();
      const reply = await client.request({ method: "tools/call", params: { name, arguments: args } }, CallToolResultSchema, options);
      check(!reply.isError && reply.content.length <= 20 && reply.content.every(item => item.type === "text"));
      const text = reply.content.map(item => item.type === "text" ? item.text : "").join("\n");
      if (text) safe(text);
      if (reply.structuredContent) { safe(JSON.stringify(reply.structuredContent)); return reply.structuredContent; }
      check(text.trim());
      try { return JSON.parse(text) as unknown; } catch { return text; }
    }
    const who = identity(await call(sites, {}), await call(user, {}), schema);
    safe(who.name); safe(who.site); safe(who.account);
    check(!expected || who.cloudId === expected.cloudId && who.site === expected.site && who.account === expected.account);
    const { cloudId } = who;
    const value = read?.key ? await call(issue, { cloudId, issueIdOrKey: read.key, ...detail }) : await call(search, { cloudId, ...query });
    stop.throwIfAborted();
    check(value && !(object(value) && (value.error || value.errorMessages || value.errors)));
    if (!read?.key) {
      const hits = object(value) ? value.issues ?? value.results ?? value.result : value;
      check(Array.isArray(hits) && hits.length <= query.maxResults);
      const text = hits.map(item => safe(project(item)));
      return { who, text: read ? text : [] }; // sonde consentie, jamais conservée
    }
    const ticket = object(value) ? value.issue ?? value.result ?? value : value;
    const text = safe(project(ticket, read.key));
    const bounded = text.length > 16000 ? `${text.slice(0, 15980)}… [truncated]` : text;
    return { who, text: bounded.match(/[\s\S]{1,2000}/gu) ?? [] };
  } finally {
    if (transport.sessionId && !stop.aborted) await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}

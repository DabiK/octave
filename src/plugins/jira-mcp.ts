// Chargé uniquement pour une connexion Atlassian. Les noms, schémas publics et requêtes
// appartiennent à Octave. Ni execute*, ni discover, ni outil choisi par le serveur.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema, ErrorCode, ListToolsResultSchema, McpError, ToolListChangedNotificationSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { addSecretVariants, maskCredentialPatterns } from "../secrets.ts";
import { ToolFailure } from "./failure.ts";
import { readable } from "./mcp.ts";
import { pinned, type Credentials, type Provider } from "./oauth.ts";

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
export interface Identity { cloudId: string; site: string; account: string; name: string }
export type Read = { key?: string };
function check(ok: unknown): asserts ok { if (!ok) throw new Error("Unexpected Jira response."); }
const refuse = (message: string): never => { throw new ToolFailure(message); };
/** Une panne, un refus et une réponse illisible n'appellent pas le même geste. */
function explain(error: unknown, reading: string): string {
  const status = error instanceof StreamableHTTPError ? error.code ?? 0 : 0;
  if (status === 401 || status === 403) return "Atlassian refused this connection. Connect Jira again. If it still fails, ask whether your organization allows Atlassian’s MCP server.";
  if (status === 429) return "Atlassian is limiting requests for now. Try again in a few minutes.";
  if (status >= 500) return `Atlassian is having a problem (HTTP ${status}). Try again in a few minutes.`;
  // `fetch` lève TypeError quand le réseau manque, DOMException quand le délai passe.
  if (error instanceof TypeError || error instanceof DOMException || error instanceof McpError && error.code === ErrorCode.RequestTimeout)
    return "Atlassian did not answer. Check your network, then try again.";
  return `Octave could not read what Atlassian answered about ${reading}. Try again. If it happens again, report this message.`;
}
/** Un caractère invisible peut cacher une consigne. Les deux liants servent aux émojis composés et au persan : un seul, devant un signe visible. */
const hidden = /(?![\u200c\u200d])[\p{Cf}\p{Cs}\x00-\x08\x0b-\x1f\x7f-\x9f]|[\u200c\u200d](?![\p{L}\p{M}\p{Extended_Pictographic}])/gu;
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
}
/** Atlassian emballe ses réponses différemment selon l'outil et la version : `data`, `issues.nodes`, ou rien. */
const opened = (value: unknown) => object(value) && object(value.data) ? value.data : value;
function issues(value: unknown): { list?: unknown[]; more: boolean } {
  const body = opened(value), found = object(body) ? body.issues ?? body.results ?? body.result : body;
  const list = object(found) ? found.nodes : found;
  // Atlassian coupe parfois à cinq. Son compte du reste s'arrête à la limite demandée : il prouve un manque, pas sa taille.
  return { list: Array.isArray(list) ? list : undefined, more: object(found) && Number(found.remainingCount) > 0 };
}
function identity(resources: unknown, info: unknown): Identity {
  const list = object(resources) ? resources.resources ?? resources.sites ?? resources.data ?? resources.result : resources;
  check(Array.isArray(list) && list.every(object) && object(info));
  // Un même site revient une fois par produit, Jira puis Confluence.
  const sites = new Map(list.map(item => [`${item.id ?? item.cloudId} ${item.url}`, item]));
  if (!sites.size) refuse("Atlassian returned no Jira site for this account. Check that it can open Jira, then connect again.");
  if (sites.size > 1) refuse(`Atlassian returned ${sites.size} sites. Connect again and select only one.`);
  const [{ id, cloudId = id, url: site }] = [...sites.values()] as [Record<string, unknown>];
  check(typeof site === "string" && /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.(?:atlassian\.net|jira\.com)\/?$/i.test(site) &&
    typeof cloudId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(cloudId));
  const account = info.account_id ?? info.accountId, name = info.name ?? info.displayName;
  check(typeof account === "string" && /^[\w:.-]{1,160}$/.test(account) && typeof name === "string" && name.trim() && name.length <= 128);
  return { site: new URL(site).hostname, cloudId, account, name };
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
  // Un de nos jetons dans une réponse la fait refuser entière.
  const ours = (text: string) => { check(!privateValues.some(v => text.includes(v))); return text; };
  const safe = (text: string) => { check(maskCredentialPatterns(text) === text && ours(text).search(hidden) < 0); return text; };
  let reading = "its tools";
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
    try {
      contract(tools, sites, {}); contract(tools, user, {});
      contract(tools, search, { cloudId: "", ...query }); contract(tools, issue, { cloudId: "", issueIdOrKey: "", ...detail });
    } catch { refuse("Atlassian changed the Jira functions Octave uses. Update Octave, then try again."); }
    async function call(name: string, args: Record<string, unknown>) {
      stop.throwIfAborted();
      const reply = await client.request({ method: "tools/call", params: { name, arguments: args } }, CallToolResultSchema, options);
      const refused = () => refuse(name === issue ? `Atlassian did not return ${args.issueIdOrKey}. Check the key, and that this account can open this issue. If your other issues do not load either, disconnect Jira and connect it again.`
        : `Atlassian accepted the connection but refused to ${name === search ? "search your issues" : "describe your account"}. Check that this account can open Jira on this site, then connect again.`);
      if (reply.isError) refused();
      check(reply.content.length <= 20);
      const text = reply.content.map(item => item.type === "text" ? item.text : "").join("\n");
      ours(text); ours(JSON.stringify(reply.structuredContent ?? null));
      let value: unknown = reply.structuredContent ?? text;
      if (typeof value === "string") try { value = JSON.parse(value); } catch { /* Une phrase, pas des données. */ }
      if (object(value) && (Number(value.code) >= 400 || value.error || value.errorMessages || value.errors)) refused();
      return value;
    }
    reading = "your site and account";
    const who = identity(await call(sites, {}), opened(await call(user, {})));
    safe(who.name); safe(who.site); safe(who.account);
    if (expected && (who.cloudId !== expected.cloudId || who.site !== expected.site || who.account !== expected.account))
      refuse("The Atlassian account or site is no longer the one you connected. Disconnect Jira, then connect it again.");
    const { cloudId } = who;
    reading = read?.key ? "this issue" : "your open issues";
    const value = read?.key ? await call(issue, { cloudId, issueIdOrKey: read.key, ...detail }) : await call(search, { cloudId, ...query });
    stop.throwIfAborted();
    const { list, more } = issues(value), shown = (item: unknown) => readable(project(item, read?.key).replace(/\r\n?/g, "\n").replace(hidden, ""), privateValues);
    if (!read?.key) {
      check(list && list.length <= query.maxResults);
      const text = list.map(shown);
      if (more) text.push("More of your open issues match, but Atlassian did not return them.");
      return { who, text: read ? text : [] }; // sonde consentie, jamais conservée
    }
    const body = opened(value), text = shown(list?.length === 1 ? list[0] : object(body) ? body.issue ?? body.result ?? body : body);
    const bounded = text.length > 16000 ? `${text.slice(0, 15980)}… [truncated]` : text;
    return { who, text: bounded.match(/[\s\S]{1,2000}/gu) ?? [] };
  } catch (error) {
    if (error instanceof ToolFailure || stop.aborted) throw error;
    throw new ToolFailure(explain(error, reading));
  } finally {
    if (transport.sessionId && !stop.aborted) await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}

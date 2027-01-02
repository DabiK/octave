// Un Google fictif pour un profil jetable. Adresses, paramètres et réponses relevés sans compte le 02/01/2027 sur les serveurs MCP de Google.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const api = "https://www.googleapis.com/auth/", string = { type: "string" };
export const googleClient = { id: "1234-demo.apps.googleusercontent.com", secret: "GOCSPX-demo-private-secret" };
type Tool = [name: string, properties?: Record<string, object>, required?: string[]];
const describe = (readOnlyHint: boolean) => ([name, properties = {}, required = []]: Tool) =>
  ({ name, description: `${name} on Google.`, annotations: { readOnlyHint, destructiveHint: false }, inputSchema: { type: "object", properties, required } });
/** Les fonctions publiées, dont celles qu'Octave ne doit pas proposer. */
const servers: Record<string, object[]> = {
  "https://gmailmcp.googleapis.com/mcp/v1": [
    ...([["search_threads", { query: string, pageSize: { type: "integer" } }], ["get_thread", { threadId: string }, ["threadId"]], ["get_message", { messageId: string }, ["messageId"]], ["list_drafts"], ["get_draft", { draftId: string }, ["draftId"]], ["list_labels"], ["list_filters"]] as Tool[]).map(describe(true)),
    ...([["create_draft", { to: { type: "array", items: string }, subject: string, body: string }], ["update_draft", { draftId: string }, ["draftId"]], ["send_message", { draftId: string }], ["reply", { messageId: string }, ["messageId"]], ["forward", { messageId: string }, ["messageId"]], ["trash_thread", { threadId: string }, ["threadId"]], ["create_filter"]] as Tool[]).map(describe(false))],
  "https://drivemcp.googleapis.com/mcp/v1": [
    ...([["search_files", { query: string }], ["list_recent_files"], ["read_file_content", { fileId: string }, ["fileId"]], ["download_file_content", { fileId: string }, ["fileId"]], ["get_file_metadata", { fileId: string }, ["fileId"]], ["get_file_permissions", { fileId: string }, ["fileId"]], ["list_file_revisions", { fileId: string }, ["fileId"]], ["list_shared_drives"], ["get_shared_drive_metadata", { sharedDriveId: string }, ["sharedDriveId"]]] as Tool[]).map(describe(true)),
    ...([["create_file", { title: string }, ["title"]], ["share_file", { fileId: string }, ["fileId"]], ["trash_file", { fileId: string }, ["fileId"]]] as Tool[]).map(describe(false))],
  "https://calendarmcp.googleapis.com/mcp/v1": [
    ...([["list_events", { calendarId: string }], ["get_event", { eventId: string }, ["eventId"]], ["list_calendars"], ["search_events", { query: string }, ["query"]], ["suggest_time"]] as Tool[]).map(describe(true)),
    ...([["create_event", { summary: string }, ["summary"]], ["delete_event", { eventId: string }, ["eventId"]]] as Tool[]).map(describe(false))],
};

/** Le fichier téléchargé chez Google, tel quel. */
export function giveGoogleApp(settings: string, kind = "installed", client = googleClient) {
  mkdirSync(settings, { recursive: true, mode: 0o700 });
  writeFileSync(join(settings, "google-client.json"), JSON.stringify({ [kind]: { client_id: client.id, project_id: "octave-demo", auth_uri: "https://accounts.google.com/o/oauth2/auth",
    token_uri: "https://oauth2.googleapis.com/token", client_secret: client.secret, redirect_uris: ["http://localhost"] } }));
}

export function fakeGoogle() {
  const original = globalThis.fetch;
  const state = { /** Droits cochés par la personne ; absent : tous ceux demandés. */ ticked: undefined as string[] | undefined, asked: new URLSearchParams(), access: "", refresh: "", exchanged: 0, refreshed: 0,
    /** Connexion retirée ou arrivée au bout des sept jours du mode test. */ ended: false, /** Refus d'un appel, avec le texte de Google. */ refusal: "", /** Refus dès l'ouverture, par exemple une API oubliée dans Google Cloud. */ closed: "", requests: [] as string[], calls: [] as string[] };
  /** Plusieurs plugins ont chacun leur accès au même compte. */
  const live = new Map<string, string>();
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  let challenge = "";
  const offline: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1:")) return original(input, init);
    state.requests.push(url);
    assert.equal(init?.redirect, "error"); assert.equal(init?.credentials, "omit");
    if (url === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(String(init.body));
      if (form.get("client_id") !== googleClient.id || form.get("client_secret") !== googleClient.secret) return json({ error: "invalid_client" }, 401);
      assert.equal(form.has("resource"), false);
      if (form.get("grant_type") === "refresh_token") {
        if (state.ended || !live.has(form.get("refresh_token")!)) return json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
        state.refreshed++; state.access = `demo-google-access-${state.exchanged}-${state.refreshed}`;
        live.set(form.get("refresh_token")!, state.access);
        // Google ne renvoie pas de nouveau jeton de renouvellement.
        return json({ access_token: state.access, expires_in: 3599, token_type: "Bearer", scope: state.asked.get("scope") });
      }
      assert.equal(form.get("code"), "4/0Ademo"); assert.equal(form.get("redirect_uri"), state.asked.get("redirect_uri"));
      assert.equal(createHash("sha256").update(form.get("code_verifier")!).digest("base64url"), challenge);
      state.exchanged++; state.access = `demo-google-access-${state.exchanged}-0`; state.refresh = `1//demo-google-refresh-${state.exchanged}`;
      live.set(state.refresh, state.access);
      return json({ access_token: state.access, refresh_token: state.refresh, expires_in: 3599, token_type: "Bearer", scope: (state.ticked ?? state.asked.get("scope")!.split(" ")).join(" ") });
    }
    const tools = servers[url];
    assert.ok(tools, `Unexpected address: ${url}`);
    if (init.method !== "POST") return new Response(null, { status: 405 });
    const { id, method, params } = JSON.parse(String(init.body)), bearer = new Headers(init.headers).get("authorization")?.replace("Bearer ", "");
    const known = [...live.values()].includes(bearer!) && !state.ended, said = (text: string, status: number) => json({ id, jsonrpc: "2.0", result: { content: [{ type: "text", text }], isError: true } }, status);
    if (state.closed && bearer) return json({ error: { code: 403, message: state.closed, status: "PERMISSION_DENIED" } }, 403);
    // Sans compte, Google se présente et donne sa liste. Seul un appel est refusé.
    if (method === "initialize") return json({ id, jsonrpc: "2.0", result: { capabilities: { tools: { listChanged: false } }, protocolVersion: params.protocolVersion, serverInfo: { name: "StatelessServer", version: "ESF" } } }, bearer && !known ? 401 : 200);
    if (id === undefined) return new Response(null, { status: 202 });
    if (method === "tools/list") return json({ id, jsonrpc: "2.0", result: { tools } }, bearer && !known ? 401 : 200);
    if (!known) return said("Request had invalid authentication credentials.", 401);
    if (state.refusal) return said(state.refusal, 403);
    state.calls.push(params.name);
    return json({ id, jsonrpc: "2.0", result: { content: [{ type: "text", text: `${params.name} ${JSON.stringify(params.arguments)} ${bearer}` }] } });
  };
  globalThis.fetch = offline;
  return { state, close: () => { globalThis.fetch = original; },
    /** Un jeton que la personne s'est procuré elle-même. */
    accept(token: string) { live.set(`own-${token}`, token); },
    /** Les jetons d'accès arrivent au bout de leur heure. */
    expire() { for (const key of live.keys()) live.set(key, `expired-${key}`); },
    /** La personne ouvre le lien d'Octave, choisit son compte et accepte. */
    async approve(launch: string, answer: "accept" | "refuse" = "accept") {
      const page = await original(launch, { redirect: "manual" }), address = new URL(page.headers.get("location")!);
      assert.equal(address.origin + address.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
      state.asked = address.searchParams; challenge = state.asked.get("code_challenge")!;
      const back = new URL(state.asked.get("redirect_uri")!);
      for (const [name, value] of Object.entries({ state: state.asked.get("state")!, iss: "https://accounts.google.com", ...(answer === "accept" ? { code: "4/0Ademo", scope: state.asked.get("scope")! } : { error: "access_denied" }) })) back.searchParams.set(name, value);
      return (await original(back)).text();
    } };
}
export const scopesOf = (...names: string[]) => names.map(name => api + name);

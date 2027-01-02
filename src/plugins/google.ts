// Gmail, Drive et Calendar par les serveurs MCP de Google. Lu aussi par la page : ni fichier, ni réseau ici.
// Google n'inscrit pas une application à la volée : Octave présente la sienne. Les adresses sont écrites ici, et rien de ce qu'annonce le réseau ne les change.
import type { Door } from "./signin.ts";

export interface GoogleApp { id: string; secret: string }
export interface GoogleService { url: string; /** Droits demandés, sans leur préfixe. */ scopes: string[]; /** Les seules fonctions qu'Octave propose : celles que ces droits permettent, sans aucun envoi. */ tools: string[] }

export const googleHost = "accounts.google.com";
export const gmail: GoogleService = { url: "https://gmailmcp.googleapis.com/mcp/v1", scopes: ["gmail.readonly", "gmail.compose"],
  tools: ["search_threads", "get_thread", "get_message", "list_labels", "list_drafts", "get_draft", "create_draft", "update_draft"] };
export const drive: GoogleService = { url: "https://drivemcp.googleapis.com/mcp/v1", scopes: ["drive.readonly"],
  tools: ["search_files", "list_recent_files", "read_file_content", "download_file_content", "get_file_metadata", "get_file_permissions", "list_file_revisions", "list_shared_drives", "get_shared_drive_metadata"] };
export const calendar: GoogleService = { url: "https://calendarmcp.googleapis.com/mcp/v1", scopes: ["calendar.calendarlist.readonly", "calendar.events.readonly"],
  tools: ["list_calendars", "list_events", "get_event", "search_events"] };
const services = new Map([gmail, drive, calendar].map(service => [service.url, service]));
/** Le service joint à cette adresse, quel que soit le nom choisi pour le plugin. */
export const googleService = (url = "") => services.get(url);

/**
 * La page de Google pour ce service. Sans adresse de révocation : Google retire d'un coup tous les accès donnés à une même app,
 * donc rendre celui d'un plugin couperait les autres, et aussi l'accès qu'on vient de renouveler.
 */
export function googleDoor({ scopes }: GoogleService, app: GoogleApp): Door {
  const issuer = `https://${googleHost}`;
  return { host: googleHost, open: true, issuer, scope: scopes.map(name => `https://www.googleapis.com/auth/${name}`).join(" "), app,
    // Sans ces deux demandes, Google peut ne donner qu'une heure d'accès.
    asks: { access_type: "offline", prompt: "consent" },
    metadata: { issuer, authorization_endpoint: `${issuer}/o/oauth2/v2/auth`, token_endpoint: "https://oauth2.googleapis.com/token", response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_post"] } };
}

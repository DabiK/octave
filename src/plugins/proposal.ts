// L'agent propose un serveur, la personne seule l'ajoute. Ici, lecture seule : rien n'est enregistré, lancé ni joint.
import { AgentRunError } from "../agent-run.ts";
import { bare, disclosed, identity, pastedItem, trust } from "./catalog.ts";
import { exposed, parseConfig } from "./config.ts";
import { readPaste, type Pasted } from "./paste.ts";
import { hidden } from "./private.ts";

/** Ce que la page reçoit avec la question : un mcp.json sans aucune valeur privée, et la raison de l'agent. */
export interface PluginProposal { server: string; reason?: string }

const bad = (reason: string): never => { throw new AgentRunError(reason); };

const secrets = "Leave private values out. Write ${NAME} where a key, a token, a password or a long identifier goes: Octave asks the person for it. If the address itself is private, ask the person to paste it in Plugins.";
/** Chaque refus dit à l'agent quoi changer. Une clé écrite en clair passe avant le reste, qui ne doit pas en détourner. */
function check(json: string): void {
  const [draft] = parseConfig(json);
  if (exposed(draft!)) return bad(secrets);
  if (draft!.blocked !== undefined) return bad(`Octave cannot use this server. ${draft!.blocked}`);
}

/** Un seul serveur, valide, dont chaque clé est une référence que la personne remplira. */
export function readProposal(input: unknown): Pasted & { title: string } {
  const found = typeof input === "string" ? readPaste(input) : [], [first] = found;
  if (!first) return bad("Octave did not recognize an MCP server here. Give its web address, its start command such as npx PACKAGE, or its mcp.json.");
  if (found.length > 1) return bad(`Propose one server at a time. This describes ${found.length}: ${found.slice(0, 8).map(({ name }) => name).join(", ")}.`);
  // Sans les légendes ni le nom que l'agent a pu écrire, vérifié avant d'être nommé d'après sa cible.
  const { mcpServers, inputs } = JSON.parse(first.json), { description: _, ...server } = Object.values(mcpServers)[0] as Record<string, unknown>;
  const asked = inputs === undefined ? {} : { inputs: Array.isArray(inputs) ? inputs.map(input => { const { description: _, ...rest } = Object(input); return rest; }) : inputs };
  const under = (name: string) => JSON.stringify({ mcpServers: { [name]: server }, ...asked });
  check(under("server"));
  // Un service du catalogue s'ajoute comme depuis Discover, sauf avec d'autres réglages.
  const known = pastedItem(under("server")), json = known && bare(under("server")) ? known.paste : under(identity(under("server")).name);
  check(json);
  const [again] = readPaste(json), item = disclosed(json);
  // La page et le service relisent ce texte : il doit décrire pour eux exactement ce qui a été vérifié ici.
  if (!item || again?.json !== json) return bad("Write only the program in command, and each of its arguments in args.");
  if (`${item.detail} ${item.also}`.includes(hidden)) return bad(secrets);
  return { ...item, title: identity(json).title };
}

const line = (text: string) => text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();

/** La question telle que tout client la montre, et ce que la page ajoute pour en faire une carte. */
export function pluginQuestion(server: unknown, why: unknown): { text: string; options: string[]; plugin: PluginProposal } {
  const { title, kind, detail, also, json } = readProposal(server);
  if (why !== undefined && why !== null && (typeof why !== "string" || why.length > 500)) return bad("Give a reason of up to 500 characters.");
  const reason = typeof why === "string" && line(why) || undefined;
  const text = [`${kind === "url" ? "Connect" : "Add"} ${title}?`, detail, also, trust(json), reason && `The agent says: ${reason}`].filter(Boolean).join("\n");
  // Une carte que la personne ne peut pas lire en entier cacherait une partie de ce qu'elle accepte.
  if (text.length > 4096) return bad("This server has settings too long for the person to check here. Ask them to paste it in Plugins.");
  return { text, options: ["It is connected", "Not now"], plugin: { server: json, ...(reason ? { reason } : {}) } };
}

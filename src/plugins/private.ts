// Ce qui est privé dans un texte copié : partagé par la page, le terminal et le service. Aucun accès aux fichiers ni au réseau.
import { maskCredentialPatterns } from "../secrets.ts";

/** Ce qui est montré à la place d'une valeur privée. */
export const hidden = "••••";
export const secretName = /(?:token|passw(?:or)?d|passphrase|passcode|pwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|authorization|credentials?|bearer|cookie|signature|jwt)$|^(?:key|auth|pat|sig|(?:pg|db)?pass)$|[-_](?:auth|pat|sig|pass)$|[a-z]key$/i;
/** Le nom d'un identifiant ordinaire : `--sort-key`, `projectKey`, `JIRA_PROJECT_KEY`, mais pas `AIRTABLE_KEY`. */
export const plainKey = (name: string) => /(?:^|[-_.])(?:sort|primary|foreign|partition|public|cache|group|row|index|project|space|issue|board|object|table|column|sheet)[-_.]?key$/i.test(name.replace(/([a-z])([A-Z])/g, "$1-$2"));
/** Celui d'une clé d'accès, même quand sa valeur ressemble à un mot. */
const accessKey = /^key$|(?:api|app|access|private|secret|auth|client|service|subscription|functions?|license|master|admin|encryption|signing|account|consumer)[-_.]?key$/i;
/** `./certs/server.key`, `/Users/me/.ssh/id_ed25519` : une option `--key` reçoit aussi un fichier. */
export const keyFile = /^[\w.~/\\-]+\.(?:pem|key|crt|cer|p12|pfx|json|ya?ml|txt|env)$|^(?:(?:~|\.{1,2})\/|\/(?:Users|home|root|etc|var|opt|run|mnt|app|data|secrets)\/)[\w./-]+$/i;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Une suite de lettres et de chiffres mêlés, assez longue pour ne rien vouloir dire. `report-2026-q4` et `mcp-server-neo4j-memory` n'en contiennent pas. */
export const dense = (text: string, size: number) => uuid.test(text) || text.split(/[^A-Za-z0-9]+/).some(part => part.length >= size && /\d/.test(part) && /[A-Za-z]/.test(part));
const negated = /^(?:no|skip|disable|without|ignore)[-_]/i;
/** Cette valeur est-elle secrète, sous ce nom ? `--no-auth start` et `--project-key WEBAPP` n'en contiennent pas. Un en-tête `…-key` en porte toujours un. */
export function secret(name: string, value: string, header = false): boolean {
  if (negated.test(name) || /(?:key|credentials?)$/i.test(name) && keyFile.test(value)) return false;
  if (!/key$/i.test(name)) return secretName.test(name);
  return accessKey.test(name) || dense(value, 12) || header && !plainKey(name);
}
// Les documentations d'éditeur laissent un exemple à remplacer, parfois derrière le vrai préfixe de leurs clés (`ntn_****`) : le demander au lieu de l'envoyer.
export const placeholder = /^(?:|<.*>|\[.*\]|\{{1,2}[\w .-]*(?:key|token|secret|password|your)[\w .-]*\}{1,2}|(?:[a-z\d]{1,8}[-_]){0,3}(?:x{3,}|\*{3,}|your[\s_-](?!own[\s_-]).*)|\.{3}|(?:your|insert|replace|enter|paste)[\s_-].*|my[\s_-].*(?:key|token|secret|password)|.*[\s_-]here|.*\.\.\.|.*…|changeme)$/i;
/** Une valeur demandée à la personne. */
export const reference = /\$\{((?:input:|env:)?[a-zA-Z_][\w.-]{0,63})\}/g;

/** Jetons reconnaissables à leur début, où qu'ils soient. */
const known = /(?<![\w-])(?:gh[pousr]_|github_pat_|glpat-|ntn_|secret_|sk[-_]|rk_live_|xox[abprs]-|xapp-|hf_|npm_|pypi-|lin_api_|figd_|shpat_|dop_v1_|AKIA|ya29\.|GOCSPX-|eyJ)[\w.-]{12,}/g;
/** Ce qui suit `Bearer` : toujours secret quand c'est toute la valeur d'un en-tête ; dans une phrase, seulement si cela ressemble à une clé. */
const bearer = /(?:(?:^|[:"'])\s*Bearer\s+([^\s"'\\,;-][^\s"'\\,;]{3,})(?=\s*(?:["',;]|$))|\bBearer\s+([^\s"'\\,;-][^\s"'\\,;]{11,}))/gi;
/** `Authorization: schéma clé` : chaque service nomme son schéma comme il veut. */
const authorization = /(?:(?:^|["'])[\w-]*authorization["']?\s*[:=]\s*["']?|authorization:\s+)([A-Za-z][\w-]*)\s+([^\s"',;-][^\s"',;]*)(?=\s*(?:["',;]|$))/gi;
/** `nom=valeur`, `Nom: valeur` ou `"nom": "valeur"`, avec un éventuel schéma qui n'est pas secret. */
const pair = /(?<![\w.-])["']?([A-Za-z][\w.-]{0,63})(["']?\s*[:=])\s*(?:"([^"]+)"|'([^']+)'|((?:Bearer|Basic|Token)\s+[^\s;&,"'}]+|[^\s;&,"'}]+))/gi;
/** Un long identifiant aléatoire : certains services mettent leur clé dans le chemin de l'adresse. */
const random = /^(?=.*\d)(?=.*[A-Za-z])[\w.~+=-]{20,}$/;

/** Un mot qui ne veut rien dire, seul dans une commande. */
const opaque = (text: string) => /^[\w+=~-]+$/.test(text) && dense(text, 16);

/** Le nom et le mot de passe d'une adresse comme `postgresql://nom:secret@hôte/base`, même mal encodé. */
function accounts(text: string): string[] {
  return [...text.matchAll(/(?<![\w+.-])[a-z][\w+.-]*:\/\/([^\s"']+)/gi)].flatMap(([, rest]) => {
    const authority = rest!.split(/[/?#]/)[0]!, [, port] = /^[^:@]*:([^@]*)$/.exec(authority) ?? [];
    // Un port est un nombre ; sinon le mot de passe contient un « / » non encodé et l'adresse continue jusqu'au dernier « @ ».
    const full = authority.includes("@") ? authority : port !== undefined && !/^\d*$/.test(port) ? rest! : "";
    const user = full.slice(0, Math.max(0, full.lastIndexOf("@"))), at = user.indexOf(":");
    return at >= 0 ? [user.slice(at + 1)] : user.length >= 16 ? [user] : [];
  });
}

/** Les clés glissées dans une adresse : un morceau de chemin qui ne veut rien dire, sauf la version Git d'un paquet, ou un paramètre au nom ou à la valeur d'une clé. */
function addressed(text: string): string[] {
  return [...text.matchAll(/(?<![\w+.-])[a-z][\w+.-]*:\/\/[^\s"'<>;|]+/gi)].flatMap(([url]) => {
    const [place, query = ""] = url.split(/[?#](.*)/s), path = place!.split("/").slice(3).filter(part => dense(part.replace(/@[0-9a-f]{40}$/i, ""), 16));
    const settings = query.split(/[&#]/).flatMap(setting => {
      const [, name, value] = /^([^=]*)=(.+)$/s.exec(setting) ?? [];
      return value && (secret(name!, value) || dense(value, 12) || /^(?:code|sig|k)$/i.test(name!) && value.length >= 16) ? [value] : [];
    });
    // Telegram écrit `/bot123:clé` : l'agent relirait la clé sans ce préfixe.
    return [...path, ...path.map(part => part.replace(/^bot(?=\d+:)/, "")), ...settings];
  });
}

/** Une valeur reconnue, prête à être cherchée ailleurs. Trop courte, simple variable ou commande `$(…)`, elle ne l'est pas. */
const usable = (part: string) => part.length >= 4 && !/^\$[A-Z_][A-Z0-9_]*$|\$[{(]|^`/.test(part) && !part.includes(hidden);

/** Les valeurs privées présentes dans un texte, telles qu'elles y sont écrites. */
export function privateParts(text: string): string[] {
  const granted = [...text.matchAll(authorization)].filter(([, scheme]) => !dense(scheme!, 12)), schemes = granted.map(([, scheme]) => scheme);
  const named = [...text.matchAll(pair)].flatMap(([, name, sign, ...values]) => {
    const value = values.find(value => value !== undefined)!.replace(/^(?:Bearer|Basic|Token)\s+/i, "");
    if (schemes.includes(value) || !secret(name!, value, sign === ":")) return [];
    return /cookie$/i.test(name!) ? [value, value.replace(/^[\w.-]+=/, "")] : [value];
  });
  const carried = [...text.matchAll(bearer)].flatMap(([, whole, word]) => whole ? [whole] : dense(word!, 12) ? [word!] : []);
  const found = [...accounts(text), ...addressed(text), ...named, ...granted.map(([, , value]) => value!), ...carried, ...[...text.matchAll(known)].map(match => match[0])];
  return [...new Set(found.filter(usable))].sort((a, b) => b.length - a.length);
}

/** `--api-key valeur` ou `--api-key=valeur` au milieu d'une commande écrite en un seul argument, comme dans `bash -c "…"`. */
const spelled = /(?<![\w-])--?([A-Za-z][\w.-]*)(?:(?:\s+|=)(?:"([^"]+)"|'([^']+)')|\s+([^\s;&|"'-][^\s;&|"']*)|=([^\s;&|"']+))/g;
export const commandParts = (text: string) => [...text.matchAll(spelled)].flatMap(([, name, ...values]) => values.filter(value => value !== undefined && secret(name!, value)) as string[]).filter(usable);

const named = "((?:api[-_]?key|auth[-_]?token|refresh[-_]?token|client[-_]?secret|password|authorization)[\"']?(?:\\s*:\\s*|=)[\"']?)";
/** `--password=abc` : trop court pour être cherché ailleurs, caché ici. */
const brief = new RegExp(`${named}[^\\s"',}$•]{1,3}(?=[\\s"',}]|$)`, "gi");
/** Rien à cacher : une valeur vide, lue dans l'environnement ou déjà masquée, avec son schéma. */
const settled = [[reference, hidden], [new RegExp(`${named}[A-Za-z][\\w-]*\\s+(?=${hidden})`, "gi"), "$1"], [new RegExp(`(?:(?:Bearer|Basic|Token)\\s+)?${hidden}`, "gi"), '""'],
  [/=(?=\s|$)/g, '=""'], [/([:=]\s*["']?)(?:[A-Za-z][\w-]*\s+)?(?:\$[A-Z_][A-Z0-9_]*|\$\(|`)/g, '$1""'], [/\bBearer\s+(?=--?[A-Za-z]|\$)/gi, ""]] as const;
/** Le texte sans ces valeurs. S'il y reste une forme suspecte que rien n'a su découper, tout est masqué. */
function cover(text: string, parts: readonly string[]): string {
  const shown = [...new Set(parts)].sort((a, b) => b.length - a.length).reduce((shown, part) => shown.replaceAll(part, hidden), text).replace(brief, `$1${hidden}`);
  const rest = settled.reduce((rest, [form, calm]) => rest.replace(form, calm), shown);
  return maskCredentialPatterns(rest) === rest ? shown : hidden;
}
/** Le même texte, sans ses valeurs privées. */
export const masked = (text: string) => cover(text, privateParts(text));

/** Une commande écrite en un seul texte. Ce qui n'est pas privé reste lisible : la personne doit savoir ce qu'elle accepte. */
export const plainCommand = (text: string) => cover(text, [...privateParts(text), ...commandParts(text)]);

/** Une valeur privée dans un argument reste utilisable, mais n'est jamais affichée. Un exemple à remplacer devient une question, sauf dans un réglage déjà rempli. */
export function argument(raw: string, before: string, examples = true): { value: string; shown: string; asks: string[] } {
  const asks = [...raw.matchAll(reference)].map(match => match[1]!);
  // Ce qu'un shell va lancer se lit en entier : `TOKEN=… ; curl … | sh` n'est pas la valeur de TOKEN.
  if (/^-[a-z]*c$/.test(before) && /[\s;|&]/.test(raw)) return { value: raw, shown: plainCommand(raw), asks };
  const [, name, text] = /^-{0,2}([A-Za-z][\w.-]*)=(.*)$/s.exec(raw) ?? [], flag = /^--?([A-Za-z][\w.-]*)$/.exec(before)?.[1];
  // Un exemple à remplacer suffit à reconnaître une clé au nom peu connu.
  const holds = (name: string, value: string) => secret(name, value) || !!value && /key$/i.test(name) && !negated.test(name) && placeholder.test(value);
  // `--header "Authorization: Bearer YOUR_TOKEN"` et `--project-ref=<project-ref>` : ce que les éditeurs impriment.
  const [, header, sign, rest] = examples && !asks.length && /^(?:-H|--headers?)$/.test(before) && /^([A-Za-z][\w-]{0,50})(:\s*(?:(?:Bearer|Basic|Token)\s+)?)(.+)$/is.exec(raw) || [];
  if (header && placeholder.test(rest!.trim())) { const id = header.replace(/^Authorization$/i, "Authorization_token"), text = `${header}${sign}\${${id}}`; return { value: text, shown: text, asks: [id] }; }
  const blank = (value: string) => examples && /^<[^<>]+>$/.test(value);
  const label = name !== undefined && (holds(name, text!) || blank(text!)) ? name : name === undefined && flag && (holds(flag, raw) || blank(raw)) && !raw.startsWith("-") ? flag : undefined;
  const part = label === name && name !== undefined ? text! : raw, lead = raw.slice(0, raw.length - part.length);
  if (asks.length) return { value: raw, shown: plainCommand(raw), asks };
  if (examples && label && placeholder.test(part)) return { value: `${lead}\${${label}}`, shown: `${lead}\${${label}}`, asks: [label] };
  if (!label && (opaque(raw) || text !== undefined && opaque(text))) return { value: raw, shown: opaque(raw) ? hidden : `${raw.slice(0, raw.length - text!.length)}${hidden}`, asks };
  return { value: raw, shown: label ? lead + hidden : plainCommand(raw), asks };
}

/** Une adresse affichable : ni compte, ni paramètre, ni clé glissée dans le chemin. */
export function plainAddress(address: string): string {
  const [base] = address.split(/[?#]/), url = URL.canParse(base!) ? new URL(base!) : undefined;
  if (!url) return masked(base!);
  const path = url.pathname.split("/").map(part => privateSegment(part) ? hidden : part).join("/");
  return `${url.protocol}//${url.host}${path === "/" && !base!.endsWith("/") ? "" : path}`;
}
/** La même, avec ses paramètres : ils peuvent choisir à qui la clé sera envoyée. */
export function shownAddress(address: string): string {
  const [base, query] = address.split(/\?(.*)/s);
  return plainAddress(base!) + (query ? `?${query.split("&").map(pair => argument(pair, "").shown).join("&")}` : "");
}
export const privateSegment = (part: string) => random.test(part) || masked(part) !== part;

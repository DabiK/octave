// Ce qui est privé dans un texte copié : partagé par la page, le terminal et le service. Aucun accès aux fichiers ni au réseau.
import { maskCredentialPatterns } from "../secrets.ts";

/** Ce qui est montré à la place d'une valeur privée. */
export const hidden = "••••";
export const secretName = /(?:token|passw(?:or)?d|passphrase|passcode|pwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|authorization|credentials?|bearer|cookie|signature|jwt)$|^(?:key|auth|pat|sig|(?:pg|db)?pass)$|[-_](?:auth|pat|sig|pass)$|[a-z]key$/i;
/** Une option ou un en-tête qui reçoit un secret, comme `x-functions-key`. Ni `--no-auth` ni `--sort-key` : la suite est un mot ordinaire. */
const secretFlag = (name: string) => (secretName.test(name) || /[-_.]key$/i.test(name)) && !/^(?:no|skip|disable|without|ignore)[-_]/i.test(name)
  && !/(?:^|[-_.])(?:sort|primary|foreign|partition|public|cache|group|row|index)[-_]?key$/i.test(name);
// Les documentations d'éditeur laissent un exemple à remplacer : le demander au lieu de l'envoyer.
export const placeholder = /^(?:|<.*>|\[.*\]|x{3,}|\*{3,}|\.{3}|(?:your|insert|replace|enter|paste)[\s_-].*|my[\s_-].*(?:key|token|secret|password)|.*[\s_-]here|.*\.\.\.|.*…|changeme)$/i;
/** Une valeur demandée à la personne. */
export const reference = /\$\{((?:input:|env:)?[a-zA-Z_][\w.-]{0,63})\}/g;

/** Jetons reconnaissables à leur début, où qu'ils soient. */
const known = /(?<![\w-])(?:gh[pousr]_|github_pat_|glpat-|ntn_|secret_|sk[-_]|rk_live_|xox[abprs]-|xapp-|hf_|npm_|pypi-|lin_api_|figd_|shpat_|dop_v1_|AKIA|ya29\.|GOCSPX-|eyJ)[\w.-]{12,}/g;
/** Ce qui suit `Bearer`, quel que soit le nom de l'en-tête. */
const bearer = /\bBearer\s+([^\s"'\\,;]{8,})/gi;
/** `nom=valeur`, `Nom: valeur` ou `"nom": "valeur"`, avec un éventuel `Bearer` qui n'est pas secret. */
const pair = /(?<![\w.-])["']?([A-Za-z][\w.-]{0,63})["']?\s*[:=]\s*(?:"([^"]+)"|'([^']+)'|((?:Bearer|Basic|Token)\s+[^\s;&,"'}]+|[^\s;&,"'}]+))/gi;
/** Un long identifiant aléatoire : certains services mettent leur clé dans le chemin de l'adresse. */
const random = /^(?=.*\d)(?=.*[A-Za-z])[\w.~+=-]{20,}$/;

/** Un mot qui ne veut rien dire, seul dans une commande : identifiant universel, ou longue suite de lettres et de chiffres. `mcp-server-neo4j-memory` n'en est pas un. */
const opaque = (text: string) => /^[\w+=~-]+$/.test(text) && (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text) || text.split(/[^A-Za-z0-9]+/).some(part => part.length >= 16 && /\d/.test(part) && /[A-Za-z]/.test(part)));

/** Le nom et le mot de passe d'une adresse comme `postgresql://nom:secret@hôte/base`, même mal encodé. */
function accounts(text: string): string[] {
  return [...text.matchAll(/\b[a-z][\w+.-]*:\/\/([^\s"']+)/gi)].flatMap(([, rest]) => {
    const authority = rest!.split(/[/?#]/)[0]!, [, port] = /^[^:@]*:([^@]*)$/.exec(authority) ?? [];
    // Un port est un nombre ; sinon le mot de passe contient un « / » non encodé et l'adresse continue jusqu'au dernier « @ ».
    const full = authority.includes("@") ? authority : port !== undefined && !/^\d*$/.test(port) ? rest! : "";
    const user = full.slice(0, Math.max(0, full.lastIndexOf("@"))), at = user.indexOf(":");
    return at >= 0 ? [user.slice(at + 1)] : user.length >= 16 ? [user] : [];
  });
}

/** Les valeurs privées présentes dans un texte, telles qu'elles y sont écrites. */
export function privateParts(text: string): string[] {
  const named = [...text.matchAll(pair)].flatMap(([, name, ...values]) => {
    if (!secretFlag(name!)) return [];
    const value = values.find(value => value !== undefined)!.replace(/^(?:Bearer|Basic|Token)\s+/i, "");
    return /cookie$/i.test(name!) ? [value, value.replace(/^[\w.-]+=/, "")] : [value];
  });
  const found = [...accounts(text), ...named, ...[...text.matchAll(known)].map(match => match[0]), ...[...text.matchAll(bearer)].map(match => match[1]!)];
  return [...new Set(found.filter(part => part.length >= 4 && !part.includes("${") && !part.includes(hidden)))].sort((a, b) => b.length - a.length);
}

/** `--api-key valeur` ou `--api-key=valeur` au milieu d'une commande écrite en un seul argument, comme dans `bash -c "…"`. */
const spelled = /(?<![\w-])--?([A-Za-z][\w.-]*)(?:(?:\s+|=)(?:"([^"]+)"|'([^']+)')|\s+([^\s;&|"'-][^\s;&|"']*)|=([^\s;&|"']+))/g;
export function commandParts(text: string): string[] {
  return [...text.matchAll(spelled)].flatMap(([, name, ...values]) => secretFlag(name!) ? values.filter(value => value !== undefined) : [])
    .filter(part => part.length >= 4 && !part.includes("${") && !part.includes(hidden));
}

/** Le texte sans ces valeurs. S'il y reste une forme suspecte que rien n'a su découper, tout est masqué. */
function cover(text: string, parts: readonly string[]): string {
  const shown = [...new Set(parts)].sort((a, b) => b.length - a.length).reduce((shown, part) => shown.replaceAll(part, hidden), text);
  const rest = shown.replace(reference, hidden).replace(new RegExp(`(?:(?:Bearer|Basic|Token)\\s+)?${hidden}`, "gi"), '""');
  return maskCredentialPatterns(rest) === rest ? shown : hidden;
}
/** Le même texte, sans ses valeurs privées. */
export const masked = (text: string) => cover(text, privateParts(text));

/** Une commande écrite en un seul texte. Ce qui n'est pas privé reste lisible : la personne doit savoir ce qu'elle accepte. */
export const plainCommand = (text: string) => cover(text, [...privateParts(text), ...commandParts(text)]);

/** Une valeur privée dans un argument reste utilisable, mais n'est jamais affichée. Un exemple à remplacer devient une question, sauf dans un réglage déjà rempli. */
export function argument(raw: string, before: string, examples = true): { value: string; shown: string; asks: string[] } {
  const asks = [...raw.matchAll(reference)].map(match => match[1]!);
  const [, name, text] = /^-{0,2}([A-Za-z][\w.-]*)=(.*)$/s.exec(raw) ?? [], flag = /^--?([A-Za-z][\w.-]*)$/.exec(before)?.[1];
  const label = name !== undefined && secretFlag(name) ? name : name === undefined && flag && secretFlag(flag) && !raw.startsWith("-") ? flag : undefined;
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
export const privateSegment = (part: string) => random.test(part) || masked(part) !== part;

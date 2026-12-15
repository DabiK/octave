// Markdown des réponses → arbre de données. La vue en fait des éléments Preact : aucun HTML du modèle n'est injecté,
// et seuls les liens http, https et mailto deviennent cliquables. Un texte coupé en plein flux (bloc de code non fermé) reste lisible.

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong" | "em" | "del"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; children: Inline[] }
  | { type: "break" };
export type Align = "left" | "center" | "right" | undefined;
export type Block =
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "paragraph"; children: Inline[] }
  | { type: "code"; lang: string; text: string }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "quote"; children: Block[] }
  | { type: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { type: "rule" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*)|$)/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const blank = (line: string) => !line.trim();

function cells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const out: string[] = [];
  let current = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (char === "\\" && text[index + 1] === "|") { current += "|"; index++; }
    else if (char === "|") { out.push(current.trim()); current = ""; }
    else current += char;
  }
  out.push(current.trim());
  return out;
}

/** Une ligne qui ouvre un autre bloc interrompt un paragraphe. */
function opensBlock(line: string, next: string | undefined): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line)
    || (line.includes("|") && next !== undefined && TABLE_RULE.test(next) && next.includes("-"));
}

export function parseMarkdown(source: string): Block[] {
  return blocks(source.replace(/\r\n?/g, "\n").split("\n"));
}

function blocks(lines: string[]): Block[] {
  const out: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (blank(line)) { index++; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!, body: string[] = [];
      const indent = line.length - line.trimStart().length;
      index++;
      while (index < lines.length && !(lines[index]!.trim().startsWith(marker[0]!.repeat(marker.length)) && lines[index]!.trim().replace(new RegExp(`^\\${marker[0]}+`), "").trim() === "")) {
        body.push(lines[index]!.replace(new RegExp(`^ {0,${indent}}`), ""));
        index++;
      }
      index++;
      out.push({ type: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) { out.push({ type: "heading", level: heading[1]!.length, children: parseInline(heading[2] ?? "") }); index++; continue; }
    if (RULE.test(line)) { out.push({ type: "rule" }); index++; continue; }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (index < lines.length && !blank(lines[index]!)) {
        const quoted = QUOTE.exec(lines[index]!);
        if (!quoted && opensBlock(lines[index]!, lines[index + 1])) break;
        body.push(quoted ? quoted[1]! : lines[index]!);
        index++;
      }
      out.push({ type: "quote", children: blocks(body) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) { index = list(lines, index, out); continue; }
    const next = lines[index + 1];
    if (line.includes("|") && next !== undefined && TABLE_RULE.test(next) && next.includes("-")) {
      const head = cells(line), align = cells(next).map((cell): Align =>
        cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : undefined);
      const rows: Inline[][][] = [];
      index += 2;
      while (index < lines.length && !blank(lines[index]!) && lines[index]!.includes("|")) {
        const row = cells(lines[index]!);
        rows.push(head.map((_, column) => parseInline(row[column] ?? "")));
        index++;
      }
      out.push({ type: "table", align: head.map((_, column) => align[column]), head: head.map(cell => parseInline(cell)), rows });
      continue;
    }
    const body: string[] = [];
    while (index < lines.length && !blank(lines[index]!) && (body.length === 0 || !opensBlock(lines[index]!, lines[index + 1]))) {
      body.push(lines[index]!.trim());
      index++;
    }
    out.push({ type: "paragraph", children: parseInline(body.join("\n")) });
  }
  return out;
}

/** Une liste et ses éléments ; le contenu d'un élément (sous-listes comprises) est relu comme des blocs. */
function list(lines: string[], index: number, out: Block[]): number {
  const first = ITEM.exec(lines[index]!)!;
  const ordered = /\d/.test(first[2]!), base = first[1]!.length;
  const items: Block[][] = [];
  while (index < lines.length) {
    const item = ITEM.exec(lines[index]!);
    if (!item || item[1]!.length !== base || /\d/.test(item[2]!) !== ordered) break;
    const contentIndent = item[1]!.length + item[2]!.length + 1;
    const body = [item[3] ?? ""];
    index++;
    while (index < lines.length) {
      const line = lines[index]!;
      if (blank(line)) {
        const following = lines.slice(index + 1).find(next => !blank(next));
        if (following !== undefined && following.length - following.trimStart().length >= Math.min(contentIndent, base + 2)) { body.push(""); index++; continue; }
        break;
      }
      const indent = line.length - line.trimStart().length;
      if (indent >= Math.min(contentIndent, base + 2)) { body.push(line.slice(Math.min(indent, contentIndent))); index++; continue; }
      if (ITEM.test(line) || opensBlock(line, lines[index + 1])) break;
      body.push(line.trim());
      index++;
    }
    items.push(blocks(body));
    if (index < lines.length && blank(lines[index]!)) {
      const following = lines.slice(index).find(next => !blank(next));
      const again = following ? ITEM.exec(following) : null;
      if (!again || again[1]!.length !== base) break;
      while (blank(lines[index]!)) index++;
    }
  }
  out.push({ type: "list", ordered, start: ordered ? Number.parseInt(first[2]!, 10) : 1, items });
  return index;
}

const SAFE_URL = /^(https?:\/\/|mailto:)/i;
const BARE_URL = /^https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"*_~`]/;

/** Texte en ligne : code, liens, gras, italique, barré, échappements, retours à la ligne. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = "";
  const flush = () => { if (plain) { out.push({ type: "text", text: plain }); plain = ""; } };
  const push = (node: Inline) => { flush(); out.push(node); };
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index), char = text[index]!;
    if (char === "\\" && /^[\\`*_{}[\]()#+\-.!|~<>]/.test(text[index + 1] ?? "")) { plain += text[index + 1]; index += 2; continue; }
    if (char === "\n") { push({ type: "break" }); index++; continue; }
    if (char === "`") {
      const run = /^`+/.exec(rest)![0];
      const end = text.indexOf(run, index + run.length);
      if (end > 0) {
        const code = text.slice(index + run.length, end);
        push({ type: "code", text: code.length > 2 && code.startsWith(" ") && code.endsWith(" ") ? code.slice(1, -1) : code });
        index = end + run.length;
        continue;
      }
      plain += run; index += run.length; continue;
    }
    if (char === "[") {
      const link = /^\[((?:[^\[\]\\]|\\.|\[[^\]]*\])*)\]\(\s*<?([^\s()<>]*(?:\([^\s()]*\)[^\s()<>]*)*)>?(?:\s+"[^"]*")?\s*\)/.exec(rest);
      if (link) {
        const children = parseInline(link[1]!);
        if (SAFE_URL.test(link[2]!)) push({ type: "link", href: link[2]!, children });
        else { flush(); out.push(...children); }
        index += link[0].length;
        continue;
      }
    }
    if (char === "<") {
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest);
      if (auto) { push({ type: "link", href: auto[1]!, children: [{ type: "text", text: auto[1]!.replace(/^mailto:/i, "") }] }); index += auto[0].length; continue; }
    }
    if ((char === "h" || char === "H") && /[^\w]$|^$/.test(text.slice(Math.max(0, index - 1), index))) {
      const bare = BARE_URL.exec(rest);
      if (bare) { push({ type: "link", href: bare[0], children: [{ type: "text", text: bare[0] }] }); index += bare[0].length; continue; }
    }
    const emphasis = delimited(text, index);
    if (emphasis) { push(emphasis.node); index = emphasis.end; continue; }
    plain += char;
    index++;
  }
  flush();
  return out;
}

/** `**gras**`, `__gras__`, `*italique*`, `_italique_` (hors d'un mot), `~~barré~~`. */
function delimited(text: string, index: number): { node: Inline; end: number } | undefined {
  for (const [marker, type] of [["**", "strong"], ["__", "strong"], ["~~", "del"], ["*", "em"], ["_", "em"]] as const) {
    if (!text.startsWith(marker, index)) continue;
    const open = index + marker.length;
    if (open >= text.length || /\s/.test(text[open]!)) continue;
    if (marker[0] === "_" && /\w/.test(text[index - 1] ?? "")) continue;
    let search = open;
    while (search < text.length) {
      const close = text.indexOf(marker, search);
      if (close < 0) break;
      const inside = text.slice(open, close);
      const tooEarly = close === open || /\s/.test(text[close - 1]!)
        || (marker.length === 1 && text[close + 1] === marker) // `*a **b** c*` : on ne ferme pas sur un double.
        || (marker[0] === "_" && /\w/.test(text[close + marker.length] ?? ""))
        || /`/.test(inside) && (inside.split("`").length - 1) % 2 === 1;
      if (!tooEarly && !inside.includes("\n\n")) return { node: { type, children: parseInline(inside) }, end: close + marker.length };
      search = close + 1;
    }
  }
  return undefined;
}

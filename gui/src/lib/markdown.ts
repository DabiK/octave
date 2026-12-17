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

// Sans quantificateurs qui se recouvrent : aucune ligne ne déclenche de retour arrière coûteux.
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
/** Au-delà, les citations imbriquées restent du texte : la pile ne déborde pas sur une entrée hostile. */
const MAX_DEPTH = 40;

/** Ouverture de bloc de code : une info qui contient un accent grave n'en est pas une (règle CommonMark). */
function fenceOf(line: string): { marker: string; lang: string } | undefined {
  const match = FENCE_OPEN.exec(line);
  if (!match) return undefined;
  const info = match[2]!;
  if (match[1]![0] === "`" && info.includes("`")) return undefined;
  return { marker: match[1]!, lang: info.trim().split(/\s+/)[0] ?? "" };
}
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*)|$)/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const isTable = (line: string, next: string | undefined) => line.includes("|") && next !== undefined && next.includes("|") && next.includes("-") && TABLE_RULE.test(next);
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
  const item = ITEM.exec(line);
  // Une liste numérotée n'interrompt un paragraphe que si elle commence à 1 (« 1984. était… » reste du texte).
  const list = item !== null && (!/\d/.test(item[2]!) || Number.parseInt(item[2]!, 10) === 1) && Boolean(item[3]?.trim());
  return Boolean(fenceOf(line)) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || list || isTable(line, next);
}

export function parseMarkdown(source: string): Block[] {
  return blocks(source.replace(/\r\n?/g, "\n").split("\n"), 0);
}

function blocks(lines: string[], depth: number): Block[] {
  if (depth > MAX_DEPTH) return [{ type: "paragraph", children: [{ type: "text", text: lines.join("\n") }] }];
  const out: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (blank(line)) { index++; continue; }
    const fence = fenceOf(line);
    if (fence) {
      const marker = fence.marker, body: string[] = [];
      const indent = line.length - line.trimStart().length;
      index++;
      while (index < lines.length && !(lines[index]!.trim().startsWith(marker[0]!.repeat(marker.length)) && lines[index]!.trim().replace(new RegExp(`^\\${marker[0]}+`), "").trim() === "")) {
        body.push(lines[index]!.replace(new RegExp(`^ {0,${indent}}`), ""));
        index++;
      }
      index++;
      out.push({ type: "code", lang: fence.lang, text: body.join("\n") });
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
      out.push({ type: "quote", children: blocks(body, depth + 1) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) { index = list(lines, index, out, depth); continue; }
    const next = lines[index + 1];
    if (isTable(line, next)) {
      const head = cells(line), align = cells(next!).map((cell): Align =>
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
    let level = 0;
    while (index < lines.length && !blank(lines[index]!)) {
      const setext = body.length > 0 ? SETEXT.exec(lines[index]!) : null;
      if (setext) { level = setext[1]![0] === "=" ? 1 : 2; index++; break; }
      if (body.length > 0 && opensBlock(lines[index]!, lines[index + 1])) break;
      // Une barre oblique en fin de ligne force le retour à la ligne : elle ne s'affiche pas.
      body.push(lines[index]!.trim().replace(/\\$/, ""));
      index++;
    }
    out.push(level ? { type: "heading", level, children: parseInline(body.join("\n")) } : { type: "paragraph", children: parseInline(body.join("\n")) });
  }
  return out;
}

/** Une liste et ses éléments ; le contenu d'un élément (sous-listes comprises) est relu comme des blocs. */
function list(lines: string[], index: number, out: Block[], depth: number): number {
  const first = ITEM.exec(lines[index]!)!;
  const ordered = /\d/.test(first[2]!), base = first[1]!.length;
  const items: Block[][] = [];
  while (index < lines.length) {
    const item = ITEM.exec(lines[index]!);
    if (!item || item[1]!.length !== base || /\d/.test(item[2]!) !== ordered) break;
    const contentIndent = item[1]!.length + item[2]!.length + 1;
    // Case à cocher d'une liste de tâches : rendue comme un symbole, sans contrôle cliquable.
    const body = [(item[3] ?? "").replace(/^\[([ xX])\][ \t]+/, (_, mark: string) => mark === " " ? "☐ " : "☑ ")];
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
    items.push(blocks(body, depth + 1));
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
// Parenthèses équilibrées admises (`…/Paris_(France)`), ponctuation finale exclue.
const BARE_URL = /^https?:\/\/(?:[^\s<>()]|\([^\s<>()]*\))*(?:[^\s<>().,;:!?'"*_~`]|\([^\s<>()]*\))/;
/** Un lien ne contient pas d'autre lien : son texte reste du texte. */
const unlink = (nodes: Inline[]): Inline[] => nodes.flatMap((node): Inline[] =>
  node.type === "link" ? unlink(node.children) : "children" in node ? [{ ...node, children: unlink(node.children) }] : [node]);

/** Texte en ligne : code, liens, gras, italique, barré, échappements, retours à la ligne. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = "";
  const flush = () => { if (plain) { out.push({ type: "text", text: plain }); plain = ""; } };
  const push = (node: Inline) => { flush(); out.push(node); };
  // Délimiteurs sans fermeture possible : on ne les recherche plus, pour rester linéaire sur une entrée hostile.
  const failed = new Set<string>();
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
        const children = unlink(parseInline(link[1]!));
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
    const emphasis = delimited(text, index, failed);
    if (emphasis) { push(emphasis.node); index = emphasis.end; continue; }
    plain += char;
    index++;
  }
  flush();
  return out;
}

/** `**gras**`, `__gras__`, `*italique*`, `_italique_` (hors d'un mot), `~~barré~~`. */
function delimited(text: string, index: number, failed: Set<string>): { node: Inline; end: number } | undefined {
  for (const [marker, type] of [["**", "strong"], ["__", "strong"], ["~~", "del"], ["*", "em"], ["_", "em"]] as const) {
    if (!text.startsWith(marker, index) || failed.has(marker)) continue;
    const open = index + marker.length;
    if (open >= text.length || /\s/.test(text[open]!)) continue;
    if (marker[0] === "_" && /\w/.test(text[index - 1] ?? "")) continue;
    let search = open;
    while (search < text.length) {
      let close = text.indexOf(marker, search);
      if (close < 0) break;
      // `***` qui ferme `**…*…***` : le double fermant est la fin de la série.
      if (marker.length === 2 && text[close + 2] === marker[0] && text[close + 3] !== marker[0]) close++;
      const inside = text.slice(open, close);
      const tooEarly = close === open || /\s/.test(text[close - 1]!)
        // `*a **b** c*` ou `*args, **kwargs` : un simple ne se ferme pas sur un double.
        || (marker.length === 1 && (text[close + 1] === marker || text[close - 1] === marker))
        || (marker[0] === "_" && /\w/.test(text[close + marker.length] ?? ""))
        || /`/.test(inside) && (inside.split("`").length - 1) % 2 === 1;
      if (!tooEarly && !inside.includes("\n\n")) return { node: { type, children: parseInline(inside) }, end: close + marker.length };
      search = close + 1;
    }
    failed.add(marker);
  }
  return undefined;
}

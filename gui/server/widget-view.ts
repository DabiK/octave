// Vues en composants des widgets (ui.view) : la spec et les données de Python deviennent un arbre de nœuds, puis du HTML.
// L'arbre est une fonction pure, testée dans Node puis recopiée telle quelle dans le cadre (Function.prototype.toString) :
// tout ce qu'elle appelle vit à l'intérieur. Python a déjà contrôlé la spec ; ici, une donnée inattendue ne dessine rien.

/** Ce qu'un clic demande : changer l'affichage, ou prévenir Python. `key` désigne une ligne par son nom, pas par sa place. */
export type ViewAct =
  | { do: "tab"; id: string; value: string }
  | { do: "open"; id: string; key: string; emit?: { name: string; value: ViewClick } }
  | { do: "emit"; name: string; value: ViewClick | null }
  | { do: "choose"; id: string; key: string; known: string; asked: string; name: string; value: ViewClick & { action: string } };
/** Ligne cliquée, avec celle qui la contient quand le composant est dans une carte ou un élément de liste. */
export interface ViewClick { index: number; label: string; parent?: ViewClick; action?: string }
/** Nœud à dessiner : `text` est du texte brut, `md` passe par le Markdown borné du kit. `key` garde son élément à une ligne qui change de place. */
export interface ViewNode { tag: string; attrs: Record<string, string>; key?: string; text?: string; md?: string; kids?: ViewNode[]; act?: ViewAct; tip?: { id: string; key: string } }
/** Réponse affichée avant que Python la note : elle vaut pour la question posée et la donnée d'alors. */
export interface ViewPick { known: string; asked: string; action: string }
/** Ce que la personne a choisi dans la vue et la largeur disponible. `viewTree` y tient les couleurs, les lignes et ce qui s'affiche de lui-même, et en retire les réponses périmées. */
export interface ViewState {
  width: number;
  tabs: Record<string, string>;
  open: Record<string, string>;
  /** Élément ouvert de lui-même, le premier à trancher : il le reste jusqu'à sa réponse. */
  auto: Record<string, string>;
  picked: Record<string, Record<string, ViewPick>>;
  tip: { id: string; key: string } | null;
  colors: Map<string, number>;
  /** Lignes du dernier dessin, par composant : une ligne garde sa clé d'une donnée à l'autre. */
  rows: Record<string, ViewRows>;
  serial: number;
  /** Change à chaque donnée reçue : entre deux, un survol ou un clic redessine les mêmes lignes. */
  version: number;
}
export interface ViewRow { index: number; key: string; name: string; cells: Record<string, unknown> }
export interface ViewRows { source: unknown; version: number; rows: ViewRow[] }

export function viewTree(payload: unknown, ui: ViewState): ViewNode {
  type Fields = Record<string, unknown>;
  type Row = ViewRow;
  /** Place d'un composant : `scope` est ce que ses textes et ses clés lisent, `parent` la ligne qui le contient. */
  interface Block { id: string; spec: Fields; width: number; scope: Fields; parent: ViewClick | null }
  const COLORS = 6, STACK = 600, GAP = 28;
  // Les composants de `COMPONENTS` (python/harness_ui.py). `title` nomme aussi une option : en dernier.
  const names = ["text", "code", "cards", "list", "bars", "dots", "treemap", "button", "columns", "title"];
  const fields = (value: unknown): Fields => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
  const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
  const num = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? value : 0;
  const el = (tag: string, cls: string, content?: string | ViewNode[], more?: Record<string, string>): ViewNode => {
    const node: ViewNode = { tag, attrs: { class: cls, ...more } };
    if (typeof content === "string") node.text = content;
    else node.kids = content ?? [];
    return node;
  };
  const root = fields(payload), data = fields(root.data);
  const nameOf = (spec: Fields): string => names.find(name => spec[name] !== undefined && spec[name] !== null) ?? "";

  const own = (from: Fields, name: string): unknown => Object.hasOwn(from, name) ? from[name] : undefined;
  // Un nombre qui nomme une ligne s'écrit tel quel ; dans un texte ou une mesure, il suit la langue du navigateur.
  // Sans `digits` : deux décimales, ou trois chiffres sous 1 (`_short` de python/harness_ui.py fait de même).
  const decimals = (value: number): number => value && Math.abs(value) < 1 ? Math.min(20, 2 - Math.floor(Math.log10(Math.abs(value)))) : 2;
  const raw = (value: unknown): string => value === null || value === undefined ? "" : String(value);
  const short = (value: unknown): string => typeof value === "number" ? (value + 0).toLocaleString(undefined, { useGrouping: false, maximumFractionDigits: decimals(value) }) : raw(value);
  const fill = (text: unknown, from: Fields): string => String(text ?? "").replace(/\{([^{}]+)\}/g, (whole, name: string) => {
    const value = own(from, name);
    return value === undefined || typeof value === "object" && value !== null ? whole : short(value);
  });
  const withUnit = (block: Block, shown: string): string => {
    const unit = typeof block.spec.unit === "string" ? fill(block.spec.unit, block.scope) : "";
    return unit ? shown + (unit.startsWith("/") ? "" : "\u00a0") + unit : shown;
  };
  const measure = (block: Block, value: unknown): string => {
    if (value === null || value === undefined || value === "") return "–";
    const digits = typeof block.spec.digits === "number" ? block.spec.digits : undefined;
    return withUnit(block, typeof value === "number"
      ? value.toLocaleString(undefined, { minimumFractionDigits: digits ?? 0, maximumFractionDigits: digits ?? decimals(value) }) : String(value));
  };
  /** Valeur d'une option pour une ligne : une colonne, ou un gabarit « {ok} sur 16 ». */
  const cell = (row: Row, option: unknown, write = short): unknown => {
    if (typeof option !== "string") return undefined;
    return option.includes("{") ? option.replace(/\{([^{}]+)\}/g, (_, name: string) => write(own(row.cells, name))) : own(row.cells, option);
  };
  /** Texte à lire. */
  const read = (row: Row, option: unknown): string => short(cell(row, option));
  /** Nom exact : libellé, couleur, groupe, onglet ou choix. Deux valeurs différentes ne se confondent jamais. */
  const name = (row: Row, option: unknown): string => raw(cell(row, option, raw));
  // Une ligne se reconnaît à son nom (et à sa couleur parmi des points), puis, entre lignes de même nom, au contenu qu'elle garde ;
  // le choix et l'état, que l'agent y note, n'y comptent pas. Dans le doute, elle est nouvelle : mieux vaut reposer une question
  // que prêter à une ligne la réponse donnée à une autre.
  const follow = (spec: Fields, before: Row[], now: Row[]): void => {
    const byName = (rows: Row[]): Map<string, Row[]> => {
      const all = new Map<string, Row[]>();
      for (const row of rows) { const same = all.get(row.name); if (same) same.push(row); else all.set(row.name, [row]); }
      return all;
    };
    const kept = (row: Row): string => JSON.stringify(Object.entries(row.cells).filter(([column]) => column !== spec.choice && column !== spec.state));
    const old = byName(before);
    for (const [name, all] of byName(now)) {
      let known = old.get(name) ?? [], rows = all;
      if (known.length > 1 || rows.length > 1) {
        // D'abord les contenus inchangés, dans l'ordre : il ne reste à comparer que ce qui a bougé.
        const same = new Map<string, { from: Row[]; to: Row[] }>();
        const at = (row: Row) => { const key = kept(row); return same.get(key) ?? same.set(key, { from: [], to: [] }).get(key)!; };
        for (const row of known) at(row).from.push(row);
        for (const row of rows) at(row).to.push(row);
        const settled = new Set<Row>();
        for (const { from, to } of same.values()) if (from.length === to.length) to.forEach((row, index) => { row.key = from[index]!.key; settled.add(row).add(from[index]!); });
        known = known.filter(row => !settled.has(row));
        rows = rows.filter(row => !settled.has(row));
      }
      if (known.length === 1 && rows.length === 1) { rows[0]!.key = known[0]!.key; continue; }
      if (!known.length || known.length * rows.length > 1000) continue;
      const alike = (a: Row, b: Row): number => Object.keys(a.cells).reduce((sum, column) => column === spec.choice || column === spec.state
        || JSON.stringify(a.cells[column]) !== JSON.stringify(own(b.cells, column)) ? sum : sum + (typeof a.cells[column] === "string" ? 1000 : 1), 0);
      const pairs = known.flatMap(from => rows.map(to => ({ from, to, score: alike(from, to) }))).sort((a, b) => b.score - a.score), taken = new Set<Row>();
      for (const { from, to, score } of pairs) {
        if (taken.has(from) || taken.has(to)) continue;
        const doubt = pairs.some(other => other.score === score && (other.from === from) !== (other.to === to) && !taken.has(other.from) && !taken.has(other.to));
        // Autant de lignes qu'avant, toutes semblables : leur ordre suffit à les suivre.
        if (doubt && known.length !== rows.length) { taken.add(from).add(to); continue; }
        to.key = from.key;
        taken.add(from).add(to);
      }
    }
  };
  const seen = new Set<string>();
  const rowsOf = (spec: Fields, scope: Fields, id: string): Row[] => {
    const kind = nameOf(spec), source = typeof spec[kind] === "string" ? list(own(scope, spec[kind] as string)) : [], before = ui.rows[id];
    seen.add(id);
    if (before?.source === source && before.version === ui.version) return before.rows;
    const rows = source.map((item, index): Row => ({ index, key: "", name: "", cells: fields(item) }));
    for (const row of rows) row.name = JSON.stringify([name(row, spec.label), kind === "dots" ? name(row, spec.color) : ""]);
    if (before) follow(spec, before.rows, rows);
    for (const row of rows) row.key ||= "#" + ++ui.serial;
    ui.rows[id] = { source, version: ui.version, rows };
    return rows;
  };
  const inside = (scope: Fields, row: Row): Fields => ({ ...scope, ...row.cells });
  const inItem = (id: string, row: Row, place: number): string => id + "/" + row.key + "/" + place;
  const inColumn = (id: string, column: number, place: number): string => id + "." + column + "." + place;

  // Relevé de toute la vue, onglets fermés et éléments repliés compris : les couleurs en usage et les questions posées.
  /** Colonnes que la spec cite, seules ou dans un gabarit, y compris dans les composants que la ligne contient. */
  const cited = (value: unknown, found = new Set<string>()): Set<string> => {
    if (typeof value === "string") { found.add(value); for (const [, name] of value.matchAll(/\{([^{}]+)\}/g)) found.add(name!); }
    else if (value !== null && typeof value === "object") for (const item of Object.values(value)) cited(item, found);
    return found;
  };
  /** La question telle que la personne la lit : ce que la vue montre de la ligne, sauf son choix, son état et les nombres de `value` et `progress`, qui bougent sans la changer. */
  const question = (row: Row, spec: Fields, { columns, measures } = asking(spec)): [string, unknown][] => Object.entries(row.cells)
    .filter(([column, value]) => columns.has(column) && (typeof value === "string" || !measures.has(column))).sort(([a], [b]) => a < b ? -1 : 1);
  const asking = (spec: Fields): { columns: Set<string>; measures: Set<string> } => {
    const columns = cited(spec);
    for (const noted of cited([spec.choice, spec.state])) columns.delete(noted);
    return { columns, measures: cited([spec.value, spec.progress]) };
  };
  /** La même avec ce que l'agent y a noté, à la valeur près : "" à la place de None la rouvre. */
  const noted = (row: Row, spec: Fields, asked?: ReturnType<typeof asking>): string => JSON.stringify([cell(row, spec.choice) ?? null, question(row, spec, asked)]);
  const askedOf = (spec: Fields): string => JSON.stringify([spec[nameOf(spec)], spec.choice, spec.actions, spec.emit]);
  const series = new Set<string>(), questions: Record<string, { asked: string; known: Map<string, string> }> = {};
  const survey = (specs: unknown[], scope: Fields, idOf: (place: number) => string): void => specs.forEach((item, place) => {
    const spec = fields(item), id = idOf(place), children = list(spec.children);
    if (nameOf(spec) === "columns") list(spec.columns).forEach((column, index) => survey(list(column), scope, at => inColumn(id, index, at)));
    if (!spec.label) return;
    const rows = rowsOf(spec, scope, id);
    if (spec.color) for (const row of rows) if (name(row, spec.color)) series.add(name(row, spec.color));
    if (spec.actions) { const asked = asking(spec); questions[id] = { asked: askedOf(spec), known: new Map(rows.map(row => [row.key, noted(row, spec, asked)])) }; }
    if (children.length) for (const row of rows) survey(children, inside(scope, row), at => inItem(id, row, at));
  });
  survey(list(root.view), data, String);
  for (const id of Object.keys(ui.rows)) if (!seen.has(id)) delete ui.rows[id];
  // Une valeur garde sa couleur tant qu'elle est dans la vue, onglet choisi ou ordre des lignes quels qu'ils soient ; une couleur libérée resert.
  for (const value of [...ui.colors.keys()]) if (!series.has(value)) ui.colors.delete(value);
  for (const value of series) if (!ui.colors.get(value)) {
    const taken = new Set(ui.colors.values());
    ui.colors.set(value, [...Array(COLORS).keys()].map(slot => slot + 1).find(slot => !taken.has(slot)) ?? 0);
  }
  // Une réponse tombe quand sa ligne ou sa question disparaît, ou quand l'agent a changé la donnée depuis.
  for (const [id, answers] of Object.entries(ui.picked)) for (const [key, pick] of Object.entries(answers)) {
    if (questions[id]?.asked !== pick.asked || questions[id].known.get(key) !== pick.known) delete answers[key];
  }
  const paint = (slot: number): string => "--c:var(--o-s" + slot + ")";
  const colorOf = (spec: Fields, row: Row): string => paint(spec.color ? ui.colors.get(name(row, spec.color)) ?? 0 : 1);

  // Options communes : chaque composant à lignes les dessine avec ces mêmes aides, ou les dit au survol quand la place manque.
  const hollowOf = (spec: Fields, row: Row): boolean => !!spec.hollow && !!cell(row, spec.hollow);
  const stateOf = (spec: Fields, row: Row): string => spec.state ? name(row, spec.state) || "todo" : "";
  const said = (block: Block, row: Row): string => {
    const { spec } = block;
    return [name(row, spec.label), spec.color === spec.label ? "" : name(row, spec.color), spec.value ? measure(block, cell(row, spec.value)) : "",
      name(row, spec.state), hollowOf(spec, row) ? String(spec.hollow) : "", read(row, spec.badge), read(row, spec.note)].filter(Boolean).join(", ");
  };
  const clicked = (block: Block, row: Row): ViewClick => ({ index: row.index, label: name(row, block.spec.label), ...(block.parent ? { parent: block.parent } : {}) });
  const emitting = (block: Block, row: Row): ViewAct | undefined => block.spec.emit ? { do: "emit", name: String(block.spec.emit), value: clicked(block, row) } : undefined;
  /** Élément cliquable au clavier et à la souris quand il a un effet, inerte sinon. */
  const press = (cls: string, kids: ViewNode[], act: ViewAct | undefined, more: Record<string, string> = {}, idle = "div"): ViewNode =>
    act ? { ...el("button", cls, kids, { type: "button", ...more }), act } : el(idle, cls, kids, more);
  // Repères faits des briques du kit (.o-dot, .o-tag, .o-bar), les mêmes que dans un widget écrit en HTML.
  const swatch = (spec: Fields, row: Row): ViewNode[] => spec.color || spec.hollow ? [el("i", hollowOf(spec, row) ? "o-swatch hollow" : "o-swatch", [])] : [];
  /** Nom d'une ligne après son état : une coche, une croix, un point qui bat ou un point éteint. */
  const naming = (spec: Fields, row: Row, cls: string): ViewNode[] => {
    const state = stateOf(spec, row), sign = state === "done" ? "✓" : state === "error" ? "✕" : "", label = el("span", cls, name(row, spec.label));
    const spoken = { role: "img", "aria-label": state };
    return !state ? [label] : [sign ? el("i", "o-sign " + state, sign, spoken) : el("i", state === "running" ? "o-dot run" : "o-dot", [], spoken), label];
  };
  const small = (spec: Fields, row: Row): ViewNode[] => read(row, spec.note) ? [el("span", "o-note", read(row, spec.note))] : [];
  const badge = (spec: Fields, row: Row): ViewNode[] => read(row, spec.badge) ? [el("span", "o-tag", read(row, spec.badge))] : [];
  const gauge = (spec: Fields, row: Row): ViewNode[] => spec.progress ? [el("div", "o-bar", [el("i", "", [], { style: "--v:" + Math.max(0, Math.min(1, num(cell(row, spec.progress)))) })])] : [];
  /** Dessine les lignes par groupe, chacun sous son titre. */
  const grouped = (spec: Fields, rows: Row[], draw: (rows: Row[]) => ViewNode[], tag = "div"): ViewNode[] => {
    if (!spec.group) return draw(rows);
    return [...new Set(rows.map(row => name(row, spec.group)))].flatMap(group => [
      { ...el(tag, "o-group", group || "–"), key: "g" + group }, ...draw(rows.filter(row => name(row, spec.group) === group))]);
  };

  /** Cadre commun des composants à lignes : titre, onglets qui filtrent, dessin, légende, ligne de survol. */
  const section = (block: Block, cls: string, draw: (rows: Row[]) => ViewNode[], extra: { head?: (rows: Row[]) => ViewNode[]; tips?: boolean } = {}): ViewNode => {
    const { id, spec, scope } = block;
    let rows = rowsOf(spec, scope, id);
    const head: ViewNode[] = [], tabs: ViewNode[] = [];
    if (typeof spec.tabs === "string") {
      const values = [...new Set(rows.map(row => name(row, spec.tabs)))], mine = ui.tabs[id];
      const chosen = mine !== undefined && values.includes(mine) ? mine : values[0];
      if (mine === undefined && chosen !== undefined) ui.tabs[id] = chosen;  // reclasser les lignes ne change pas d'onglet
      if (values.length > 1) tabs.push(el("div", "o-tabs", values.map(value => ({
        ...el("button", "o-tab", value || "–", { type: "button", "aria-pressed": String(value === chosen) }), act: { do: "tab", id, value } })), { role: "group" }));
      rows = rows.filter(row => name(row, spec.tabs) === chosen);
    }
    if (typeof spec.title === "string" && spec.title) head.push(el("h3", "o-subtitle", fill(spec.title, scope)));
    head.push(...extra.head?.(rows) ?? [], ...tabs);
    const kids: ViewNode[] = [];
    if (head.length) kids.push(el("div", "o-head", head));
    kids.push(...draw(rows));
    const keys: ViewNode[] = [];
    const shown = [...new Set(rows.map(row => name(row, spec.color)))].filter(Boolean);
    if (spec.color !== spec.label && shown.length > 1) for (const value of shown) {
      keys.push(el("span", "o-key", [el("i", "o-swatch", [], { style: paint(ui.colors.get(value) ?? 0) }), el("span", "", value)]));
    }
    if (rows.some(row => hollowOf(spec, row))) keys.push(el("span", "o-key", [el("i", "o-swatch hollow", []), el("span", "", String(spec.hollow))]));
    if (keys.length || extra.tips) {
      const over = extra.tips && ui.tip?.id === id ? rows.find(row => row.key === ui.tip?.key) : undefined, tip = over && said(block, over);
      // La ligne de survol prend la place de la légende : rien ne bouge sous la souris.
      kids.push(el("div", "o-legend", tip ? [el("span", "o-tip", tip)] : keys));
    }
    return el("section", "o-block " + cls, kids);
  };

  // Cartes et listes montrent la même chose, côte à côte ou l'une sous l'autre : contenu, boutons et choix sont communs.
  const actionsOf = (spec: Fields): string[] => list(spec.actions).filter(action => typeof action === "string") as string[];
  const chosenOf = (block: Block, row: Row): string => ui.picked[block.id]?.[row.key]?.action ?? name(row, block.spec.choice);
  const content = (block: Block, row: Row, width: number): ViewNode[] => {
    const { id, spec, scope } = block, value = clicked(block, row), chosen = chosenOf(block, row);
    const kids = list(spec.children).flatMap((child, place) => component(child, { id: inItem(id, row, place), width, scope: inside(scope, row), parent: value }));
    const actions = actionsOf(spec);
    if (actions.length && spec.emit) kids.push(el("div", "o-row", actions.map(action => ({
      // Une question aux textes différents a d'autres boutons : une touche destinée à la précédente ne répond pas à celle-ci.
      ...el("button", action === chosen ? "o-choice on" : "o-choice", action, { type: "button", "aria-pressed": String(action === chosen) }), key: JSON.stringify(question(row, spec).filter(([, value]) => typeof value === "string")) + action,
      act: { do: "choose", id, key: row.key, known: noted(row, spec), asked: askedOf(spec), name: String(spec.emit), value: { ...value, action } } }))));
    return kids;
  };
  // Des rangées égales : quatre cartes se rangent par quatre ou deux par deux, jamais trois et une seule.
  const evenly = (count: number, width: number, least: number): number => Math.max(1, Math.ceil(count / Math.ceil(count / Math.max(1, Math.floor((width + GAP) / (least + GAP))))));
  const cards = (block: Block): ViewNode => section(block, "o-cards", rows => {
    const { spec, width } = block, rich = list(spec.children).length > 0 || actionsOf(spec).length > 0;
    return grouped(spec, rows, own => {
      const across = evenly(own.length || 1, width, rich ? 200 : 126), room = (width - GAP * (across - 1)) / across - 26;
      return [el("div", "o-cards-row", own.map(row => {
        const act = actionsOf(spec).length ? undefined : emitting(block, row);
        const kids = [press("o-card-head", [...rich ? swatch(spec, row) : [], ...naming(spec, row, "o-card-label"), ...badge(spec, row)], act)];
        if (spec.value) kids.push(el("b", "o-card-value", measure(block, cell(row, spec.value))));
        kids.push(...small(spec, row), ...gauge(spec, row));
        const chosen = chosenOf(block, row);
        if (chosen && !actionsOf(spec).includes(chosen)) kids.push(el("span", "o-item-choice", chosen));
        const body = content(block, row, room);
        if (body.length) kids.push(el("div", "o-body", body));
        // Un chiffre seul se passe de cadre ; une carte qui contient d'autres composants prend celui du kit.
        return { ...el("div", rich ? "o-item-card o-card" : "o-item-card" + (spec.color || spec.hollow ? " keyed" : "") + (hollowOf(spec, row) ? " hollow" : ""), kids, { style: colorOf(spec, row) }), key: "r" + row.key };
      }), { style: "grid-template-columns:repeat(" + across + ",minmax(0,1fr))" })].map(node => ({ ...node, key: "c" + (own[0] ? name(own[0], spec.group) : "") }));
    });
  });
  const items = (block: Block): ViewNode => {
    const { id, spec, width } = block, actions = actionsOf(spec), folds = actions.length > 0 || list(spec.children).length > 0;
    return section(block, "o-list", rows => {
      // Une ligne partie ne laisse pas la liste bloquée ; "" est l'élément refermé par la personne.
      const mine = ui.open[id], kept = mine === "" || rows.some(row => row.key === mine);
      const waiting = actions.length ? rows.filter(row => !chosenOf(block, row)) : [], next = waiting.find(row => row.key === ui.auto[id]) ?? waiting[0];
      if (next) ui.auto[id] = next.key;
      const opened = kept ? mine : next?.key;
      return [el("ol", "o-items", grouped(spec, rows, own => own.map(row => {
        const chosen = chosenOf(block, row), open = folds && opened === row.key;
        const head = [el("span", "o-item-label", [...swatch(spec, row), ...naming(spec, row, "o-item-name"), ...badge(spec, row)]), ...small(spec, row)];
        const line = [el("span", "o-item-main", head)];
        if (spec.value) line.push(el("span", "o-item-value", measure(block, cell(row, spec.value))));
        if (chosen) line.push(el("span", "o-item-choice", chosen));
        // Ouvrir un élément prévient aussi l'agent, sauf quand ses boutons s'en chargent.
        const tell = !actions.length && !open && spec.emit ? { emit: { name: String(spec.emit), value: clicked(block, row) } } : {};
        const act: ViewAct | undefined = folds ? { do: "open", id, key: open ? "" : row.key, ...tell } : emitting(block, row);
        const kids = [press("o-item-head", line, act, folds ? { "aria-expanded": String(open) } : {}), ...gauge(spec, row)];
        if (open) kids.push(el("div", "o-body", content(block, row, width)));
        return { ...el("li", chosen ? "o-item settled" : "o-item", kids, { style: colorOf(spec, row) }), key: "r" + row.key };
      }), "li"))];
    }, { head: rows => {
      const done = rows.filter(row => chosenOf(block, row)).length;
      return actions.length ? [el("span", "o-count", done + " / " + rows.length, { "aria-label": done + " of " + rows.length + " settled" })] : [];
    } });
  };

  const bars = (block: Block): ViewNode => section(block, "o-bars", rows => {
    const { spec } = block, top = Math.max(0, ...rows.map(row => num(cell(row, spec.value))));
    return [el("div", "o-bars-rows", grouped(spec, rows, own => own.flatMap(row => [
      { ...press("o-bars-name", [el("span", "o-bars-label", naming(spec, row, "o-bars-text")), ...small(spec, row)], emitting(block, row)), key: "n" + row.key },
      { key: "b" + row.key, ...el("div", "o-bars-track", [
        el("i", hollowOf(spec, row) ? "o-bars-fill hollow" : "o-bars-fill", [], { "data-state": stateOf(spec, row) || "done", style: "--v:" + (top ? num(cell(row, spec.value)) / top : 0) + ";" + colorOf(spec, row) }),
        el("span", "o-bars-value", measure(block, cell(row, spec.value))), ...badge(spec, row)]), act: emitting(block, row) }])))];
  });

  const dots = (block: Block): ViewNode => {
    const { id, spec } = block;
    return section(block, "o-dots", rows => {
      const drawn = rows.filter(row => typeof cell(row, spec.value) === "number");
      const values = drawn.map(row => num(cell(row, spec.value)));
      // Graduations rondes : 1, 2 ou 5 fois une puissance de dix, zéro compris.
      const low = Math.min(0, ...values), high = Math.max(0, ...values), rough = (high - low || 1) / 4, power = 10 ** Math.floor(Math.log10(rough));
      const step = [1, 2, 5, 10].map(n => n * power).find(size => size >= rough) ?? rough;
      const from = Math.floor(low / step) * step, to = Math.max(from + step, Math.ceil(high / step) * step);
      const at = (value: number): string => ((value - from) / (to - from) * 100).toFixed(2) + "%";
      const plot = grouped(spec, rows, part => [...new Set(part.map(row => name(row, spec.label)))].flatMap(label => {
        const line = part.filter(row => name(row, spec.label) === label && drawn.includes(row)), all = line.map(row => num(cell(row, spec.value)));
        const marks: ViewNode[] = line.length > 1 ? [el("i", "o-range", [], { style: "left:" + at(Math.min(...all)) + ";right:calc(100% - " + at(Math.max(...all)) + ")" })] : [];
        for (const row of line) {
          const act = emitting(block, row);
          marks.push({ ...press(hollowOf(spec, row) ? "o-mark hollow" : "o-mark", [], act, { ...(act ? {} : { role: "img" }), "data-state": stateOf(spec, row) || "done",
            "aria-label": said(block, row), style: "left:" + at(num(cell(row, spec.value))) + ";" + colorOf(spec, row) }, "i"), key: row.key, tip: { id, key: row.key } });
        }
        const place = JSON.stringify([part[0] ? name(part[0], spec.group) : "", label]);
        return [{ ...el("span", "o-dots-name", label), key: "n" + place }, { ...el("div", "o-dots-line", marks), key: "l" + place }];
      }));
      // Les graduations prennent les décimales de leur pas : sous 0,01, elles restent distinctes.
      const ticks: ViewNode[] = [], places = Math.min(20, Math.max(0, -Math.floor(Math.log10(step))));
      for (let i = 0; from + i * step <= to + step / 1e6 && i < 12; i++) {
        const value = Number((from + i * step).toPrecision(12));
        ticks.push(el("span", "", withUnit(block, value.toLocaleString(undefined, { maximumFractionDigits: places })), { style: "left:" + at(value) }));
      }
      return [el("div", "o-dots-rows", [...plot, el("span", ""), el("div", "o-axis", ticks)])];
    }, { tips: true });
  };

  // Pavage « squarified » : chaque rangée s'arrête quand un bloc de plus rendrait ses voisins trop allongés.
  const pack = <T extends { size: number }>(items: T[], x: number, y: number, w: number, h: number, put: (item: T, x: number, y: number, w: number, h: number) => void): void => {
    const queue = items.filter(item => item.size > 0).sort((a, b) => b.size - a.size);
    let left = queue.reduce((sum, item) => sum + item.size, 0);
    while (queue.length && w > 0 && h > 0) {
      const side = Math.min(w, h), scale = w * h / left, row: T[] = [];
      let area = 0, worst = Infinity;
      while (queue.length) {
        const next = area + queue[0]!.size * scale, sizes = [...row, queue[0]!].map(item => item.size * scale);
        const ratio = Math.max(side * side * Math.max(...sizes) / (next * next), next * next / (side * side * Math.min(...sizes)));
        if (ratio > worst) break;
        worst = ratio;
        area = next;
        row.push(queue.shift()!);
      }
      const thick = area / side;
      let along = 0;
      for (const item of row) {
        const long = item.size * scale / thick;
        if (w < h) put(item, x + along, y, long, thick); else put(item, x, y + along, thick, long);
        along += long;
        left -= item.size;
      }
      if (w < h) { y += thick; h -= thick; } else { x += thick; w -= thick; }
    }
  };
  const treemap = (block: Block): ViewNode => {
    const { id, spec, width } = block;
    return section(block, "o-treemap", rows => {
      const height = Math.round(Math.max(220, Math.min(440, width * 0.55))), kids: ViewNode[] = [];
      const place = (x: number, y: number, w: number, h: number): string =>
        "left:" + (x / width * 100).toFixed(3) + "%;top:" + (y / height * 100).toFixed(3) + "%;width:" + (w / width * 100).toFixed(3) + "%;height:" + (h / height * 100).toFixed(3) + "%";
      const tile = (item: { size: number; row: Row }, x: number, y: number, w: number, h: number): void => {
        const { row } = item, label = name(row, spec.label), act = emitting(block, row), inner: ViewNode[] = [];
        // Un chemin de fichier se lit par son nom ; « CI/CD », « gpt/5.5 » ou une date restent entiers.
        const file = /^\S+\/([^/\s]+\.[A-Za-z]\w*)$/.exec(label)?.[1];
        if (w > 44 && h > 22) inner.push(el("span", "o-tile-name", file ?? label));
        inner.push(...badge(spec, row));
        const node = press(hollowOf(spec, row) ? "o-tile hollow" : "o-tile", inner, act, { ...(act ? {} : { role: "img" }), "aria-label": said(block, row),
          "data-state": stateOf(spec, row) || "done", style: place(x, y, w, h) + ";" + colorOf(spec, row) });
        node.key = row.key;
        node.tip = { id, key: row.key };
        kids.push(node);
      };
      const sized = rows.map(row => ({ size: num(cell(row, spec.value)), row }));
      if (!spec.group) pack(sized, 0, 0, width, height, tile);
      else {
        const groups: Record<string, typeof sized> = {};
        for (const item of sized) (groups["g" + name(item.row, spec.group)] ??= []).push(item);
        pack(Object.entries(groups).map(([key, own]) => ({ name: key.slice(1), own, size: own.reduce((sum, item) => sum + item.size, 0) })), 0, 0, width, height, (group, x, y, w, h) => {
          const strip = h > 60 && w > 40 ? 20 : 0;
          if (strip) kids.push(el("span", "o-zone", group.name || "–", { style: place(x, y, w, strip) }));
          pack(group.own, x, y + strip, Math.max(1, w - 6), Math.max(1, h - strip - 6), tile);
        });
      }
      return [el("div", "o-map", kids, { style: "height:" + height + "px", role: "group" })];
    }, { tips: true });
  };

  // Une fonction hissée : une carte ou un élément de liste dessine à son tour n'importe quel composant.
  function component(raw: unknown, place: Omit<Block, "spec">): ViewNode[] {
    const spec = fields(raw), block = { ...place, spec }, { id, width, scope, parent } = place;
    switch (nameOf(spec)) {
      case "title": return [el("h2", "o-title", fill(spec.title, scope))];
      case "text": { const md = fill(spec.text, scope); return md.trim() ? [{ tag: "div", attrs: { class: "o-text" }, md }] : []; }
      case "code": { const text = String(spec.code), code = /^\s*\{[^{}]+\}\s*$/.test(text) ? fill(text.trim(), scope) : text; return code.trim() ? [el("pre", "o-code", code)] : []; }
      case "cards": return [cards(block)];
      case "list": return [items(block)];
      case "bars": return [bars(block)];
      case "dots": return [dots(block)];
      case "treemap": return [treemap(block)];
      case "button": return [el("div", "o-row", [{ ...el("button", "o-primary", fill(spec.button, scope), { type: "button" }), act: { do: "emit", name: String(spec.emit), value: parent } }])];
      case "columns": {
        const columns = list(spec.columns), weights = columns.map((_, index) => num(list(spec.widths)[index]) || 1), total = weights.reduce((sum, weight) => sum + weight, 0);
        const side = width >= STACK, room = width - GAP * (columns.length - 1);
        return [el("div", "o-columns", columns.map((column, index) => el("div", "o-column", list(column).flatMap((item, at) =>
          component(item, { id: inColumn(id, index, at), width: side ? room * weights[index]! / total : width, scope, parent })))),
          side ? { style: "grid-template-columns:" + weights.map(weight => "minmax(0," + weight + "fr)").join(" ") } : undefined)];
      }
      default: return [];
    }
  }
  return el("div", "o-view", list(root.view).flatMap((item, index) => component(item, { id: String(index), width: Math.max(200, ui.width), scope: data, parent: null })));
}

/** Styles des composants. Couleurs de série vérifiées sur le fond du widget et celui d'une carte, en clair et en sombre (contraste, daltonisme) ; `--o-s0` reçoit le reste. */
export const VIEW_CSS = `
  :root { --o-s0: #7D7D77; --o-s1: #338CED; --o-s2: #E76624; --o-s3: #00A888; --o-s4: #D28E05; --o-s5: #E24D8B; --o-s6: #0AAC23; }
  :root[data-theme="light"] { --o-s0: #8B8B85; --o-s1: #257DE0; --o-s2: #DB5A17; --o-s3: #009476; --o-s4: #AE7A00; --o-s5: #D9508F; --o-s6: #007A14; }
  @keyframes o-scan { 50% { opacity: .04; } }
  .o-view { padding: 2px 0 4px;
  &, .o-column { display: grid; grid-template-columns: minmax(0, 1fr); gap: 22px; align-content: start; }
  .o-columns { display: grid; grid-template-columns: minmax(0, 1fr); gap: 22px 28px; }
  .o-title { margin: 0; font-size: 21px; line-height: 1.2; font-weight: 600; letter-spacing: -.015em; text-wrap: balance; }
  .o-text { color: var(--muted); max-width: 68ch; } .o-text strong { color: var(--text); font-weight: 600; }
  .o-text p, .o-text ul { margin: 0 0 6px; } .o-text > :last-child { margin-bottom: 0; }
  .o-code { margin: 0; padding: 9px 11px; border-radius: 6px; background: var(--raised); white-space: pre-wrap; overflow-wrap: anywhere; } .o-card .o-code { background: var(--o-surface); }
  .o-block { display: grid; gap: 10px; min-width: 0; } .o-block:focus { outline: none; }
  .o-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; min-height: 28px; }
  .o-subtitle { margin: 0; font-size: 14px; font-weight: 600; }
  .o-count { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
  .o-tabs { display: inline-flex; margin-left: auto; padding: 2px; border-radius: 8px; background: var(--raised); }
  .o-tab { border: 0; background: none; color: var(--muted); padding: 3px 11px; } .o-tab[aria-pressed="true"] { background: var(--bg); color: var(--text); }
  .o-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; min-height: 20px; font-size: 12.5px; color: var(--muted); }
  .o-key { display: inline-flex; align-items: center; gap: 6px; } .o-tip { color: var(--text); }
  .o-swatch { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--c); } .o-swatch.hollow { background: none; border: 2px solid var(--c, var(--muted)); }
  .o-sign { flex: none; width: 8px; font: 600 12px/1 var(--sans); } .o-sign.done { color: var(--green); } .o-sign.error { color: var(--red); }
  .o-note { color: var(--muted); font-size: 13px; font-weight: 400; overflow-wrap: anywhere; }
  .o-tag { flex: none; }
  .o-bar { margin-top: 7px; height: 4px; background: color-mix(in srgb, var(--c) 24%, var(--o-surface)); } .o-bar > i { background: var(--c); }
  .o-group { grid-column: 1 / -1; padding: 8px 0 4px; font-size: 12px; color: var(--muted); }
  .o-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .o-card-head, .o-bars-name, .o-item-head { border: 0; padding: 0; border-radius: 4px; background: none; text-align: left; font-size: inherit; }
  button:is(.o-card-head, .o-bars-name, .o-item-head):hover :is(.o-card-label, .o-bars-text, .o-item-name) { text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
  .o-cards-row { display: grid; gap: 18px 28px; }
  .o-item-card { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: 1px; min-width: 0; } .o-item-card > .o-body { margin-top: 10px; }
  .o-item-card.keyed { padding-top: 9px; border-top: 3px solid var(--c); } .o-item-card.hollow { border-top-style: double; }
  .o-card-head { display: flex; align-items: center; gap: 7px; min-width: 0; } .o-card-label { font-weight: 600; font-size: 13.5px; min-width: 0; overflow-wrap: anywhere; }
  .o-card-value { font-size: 27px; line-height: 1.15; font-weight: 600; letter-spacing: -.03em; overflow-wrap: anywhere; }
  .o-items { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
  .o-item, .o-items > .o-group { border-bottom: 1px solid var(--line); }
  .o-item-head { display: flex; align-items: baseline; gap: 12px; width: 100%; padding: 9px 0; font-size: 14px; }
  .o-item-main { flex: 1; min-width: 0; display: grid; gap: 1px; } .o-item-label { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .o-item-name { min-width: 0; overflow-wrap: anywhere; } .o-item-value { font-variant-numeric: tabular-nums; white-space: nowrap; } .o-item-choice { color: var(--muted); font-size: 13px; }
  .o-item-head[aria-expanded]::after { content: ""; flex: none; align-self: center; width: 6px; height: 6px; margin: 0 4px; border: solid var(--muted); border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); }
  .o-item-head[aria-expanded="true"]::after { transform: rotate(45deg); }
  .o-item-head[aria-expanded="true"] .o-item-name { font-weight: 600; } .o-item.settled .o-item-name { color: var(--muted); }
  .o-item > .o-bar { margin: -2px 0 9px; } .o-item > .o-body { padding: 0 0 13px; }
  .o-bars-rows, .o-dots-rows { display: grid; grid-template-columns: fit-content(34%) minmax(0, 1fr); gap: 0 12px; align-items: center; font-size: 13.5px; }
  .o-bars-text, .o-dots-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .o-bars-name { display: grid; min-width: 0; padding: 3px 0; line-height: 1.35; } .o-bars-label { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .o-bars-track { display: flex; align-items: center; gap: 8px; height: 26px; }
  .o-bars-fill { flex: none; width: calc(var(--v) * (100% - 100px)); min-width: 1px; height: 18px; border-radius: 0 4px 4px 0; background: var(--c); transition: width .4s ease; }
  .o-bars-fill[data-state="todo"] { background: var(--line-strong); } .o-bars-fill[data-state="running"], .o-mark[data-state="running"] { animation: o-pulse 1.4s ease-in-out infinite; }
  .o-bars-fill[data-state="error"] { outline: 2px solid var(--red); outline-offset: 1px; } .o-bars-fill.hollow { background: none; box-shadow: inset 0 0 0 2px var(--c); }
  .o-bars-value { white-space: nowrap; font-variant-numeric: tabular-nums; }
  .o-dots-line { position: relative; height: 32px; border-bottom: 1px solid var(--line); }
  .o-dots-name { height: 32px; line-height: 31px; border-bottom: 1px solid var(--line); margin-right: -12px; padding-right: 12px; }
  .o-range { position: absolute; top: 50%; height: 2px; margin-top: -1px; background: var(--line-strong); }
  .o-mark { position: absolute; top: 50%; width: 13px; height: 13px; margin: -6.5px; padding: 0; border: 3px solid var(--c); border-radius: 50%; background: var(--c); box-shadow: 0 0 0 2px var(--o-surface); transition: left .4s ease; }
  .o-mark[data-state="todo"] { border-color: var(--line-strong); background: var(--line-strong); } .o-mark[data-state="error"] { outline: 2px solid var(--red); outline-offset: 2px; }
  .o-mark.hollow { background: var(--o-surface); } .o-mark:hover { z-index: 2; border-color: var(--c); box-shadow: 0 0 0 2px var(--text); }
  .o-mark:focus-visible { z-index: 2; outline: 2px solid var(--text); outline-offset: 3px; }
  .o-axis { position: relative; height: 22px; margin-top: 4px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .o-axis span { position: absolute; transform: translateX(-50%); white-space: nowrap; } .o-axis span:first-child { transform: none; } .o-axis span:last-child { transform: translateX(-100%); }
  .o-map { position: relative; }
  .o-zone { position: absolute; padding: 0 2px; font-size: 12px; line-height: 18px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .o-tile { position: absolute; display: flex; align-items: flex-start; padding: 0; border: 1px solid var(--o-surface); border-radius: 4px; background: color-mix(in srgb, var(--c) 34%, var(--o-surface)); color: var(--text); font-size: 12px; line-height: 1.3; text-align: left; overflow: hidden; box-shadow: inset 0 0 0 2px var(--ring, transparent); }
  .o-tile[data-state="todo"] { background: var(--raised); color: var(--muted); }
  .o-tile[data-state="running"] { background: color-mix(in srgb, var(--c) 12%, var(--o-surface)); --ring: var(--c); }
  .o-tile[data-state="running"]::before { content: ""; position: absolute; inset: 0; background: var(--c); opacity: .3; animation: o-scan 1.4s ease-in-out infinite; }
  .o-tile[data-state="error"] { background: color-mix(in srgb, var(--red) 24%, var(--o-surface)); }
  .o-tile.hollow { background: none; --ring: var(--c); } .o-tile[data-state="error"] { --ring: var(--red); }
  .o-tile:hover { --ring: var(--text); } .o-tile:focus-visible { outline-offset: -2px; z-index: 2; }
  .o-tile-name { position: relative; padding: 3px 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .o-tile > .o-tag { position: absolute; right: 3px; bottom: 3px; padding: 0 6px; border: 0; border-radius: 5px; background: var(--text); color: var(--bg); font-weight: 600; line-height: 19px; }
  .o-choice { padding: 5px 13px; } .o-choice.on { border-color: var(--text); }
  .o-primary { padding: 6px 15px; background: var(--text); border-color: var(--text); color: var(--bg); font-weight: 500; }
  .o-primary:hover:not(:disabled) { border-color: var(--text); background: color-mix(in srgb, var(--text) 86%, var(--bg)); }
  @media (prefers-reduced-motion: reduce) { .o-mark, .o-bars-fill, .o-tile::before { transition: none !important; animation: none !important; } }
  }
`;

// Rendu dans le cadre, après celui des schémas dont il reprend `htmlNode` et `markdown`. Ni accent grave ni `${` ici : ce texte vit dans un String.raw.
const renderer = String.raw`
  function createView(target, initial) {
    const host = typeof target === "string" ? document.querySelector(target) : target;
    if (!host || !host.append) throw new Error("octave.view target element not found.");
    const wrap = htmlNode("div", "");
    host.replaceChildren(wrap);
    const ui = { width: wrap.clientWidth || 640, tabs: {}, open: {}, auto: {}, picked: {}, tip: null, colors: new Map(), rows: {}, serial: 0, version: 0 };
    const drawn = new WeakMap();
    let payload = initial, tree = null;
    // Un nœud de même balise et de même ligne, ou à la même place, est modifié et jamais recréé : focus et transitions tiennent d'une donnée à l'autre.
    function apply(element, node) {
      const before = drawn.get(element) || { attrs: {} };
      for (const name in before.attrs) if (!(name in node.attrs)) element.removeAttribute(name);
      for (const name in node.attrs) if (before.attrs[name] !== node.attrs[name]) element.setAttribute(name, node.attrs[name]);
      drawn.set(element, node);
      if (node.md !== undefined) { if (before.md !== node.md) element.innerHTML = markdown(node.md); return; }
      if (node.text !== undefined) { if (before.text !== node.text) element.textContent = node.text; return; }
      if (before.md !== undefined || before.text !== undefined) element.replaceChildren();
      const rows = new Map();
      for (const child of element.childNodes) { const was = drawn.get(child); if (was && was.key) rows.set(was.key, child); }
      node.kids.forEach((kid, index) => {
        const here = element.childNodes[index] || null, old = kid.key ? rows.get(kid.key) : here, was = old && drawn.get(old);
        if (was && was.tag === kid.tag && was.key === kid.key) {
          if (old !== here) element.insertBefore(old, here);
          apply(old, kid);
          return;
        }
        const fresh = document.createElement(kid.tag);
        apply(fresh, kid);
        element.insertBefore(fresh, here);
      });
      while (element.childNodes.length > node.kids.length) element.lastChild.remove();
    }
    function paint() {
      const active = document.activeElement, held = active && wrap.contains(active) ? active : null;
      const block = held && held.closest(".o-block"), item = held && held.closest(".o-item");
      tree = viewTreeOf(payload, ui);
      apply(wrap, tree);
      if (!held || document.activeElement === held) return;
      // Déplacer un élément lui retire le focus : on le lui rend. S'il a disparu, le focus va à l'élément ouvert de la liste ou au
      // composant lui-même, jamais à un bouton : une touche déjà partie répondrait à la place de la personne.
      const next = held.isConnected ? held : block && block.isConnected
        ? block.querySelector('.o-item-head[aria-expanded="true"]') || (item && item.isConnected && item.querySelector(".o-item-head")) || block : null;
      if (!next) return;
      if (next === block) block.tabIndex = -1;
      next.focus({ preventScroll: true });
    }
    function holderOf(name, event) {
      for (let element = event.target; element && element !== wrap; element = element.parentNode) {
        const node = drawn.get(element);
        if (node && node[name]) return element;
      }
      return null;
    }
    function nodeWith(name, event) {
      const element = holderOf(name, event);
      return element && drawn.get(element)[name];
    }
    let clicked = null;
    wrap.addEventListener("click", event => {
      const act = nodeWith("act", event), element = holderOf("act", event), again = event.detail > 1;
      const same = element === clicked;
      if (!again) clicked = element;
      // Le second clic d'un double-clic tombe sur ce que le premier vient de faire apparaître : il ne vaut que pour le même
      // bouton, et jamais pour une réponse ou un pli, que le premier a déjà changés.
      if (!act || (again && (!same || act.do === "choose" || act.do === "open"))) return;
      if (act.do === "emit") { octave.emit(act.name, act.value); return; }
      if (act.do === "tab") ui.tabs[act.id] = act.value;
      else if (act.do === "open") {
        ui.open[act.id] = act.key;
        if (act.emit) octave.emit(act.emit.name, act.emit.value);
      }
      else if (act.do === "choose") {
        (ui.picked[act.id] = ui.picked[act.id] || {})[act.key] = { known: act.known, asked: act.asked, action: act.value.action };
        delete ui.open[act.id];
        octave.emit(act.name, act.value);
      }
      paint();
    });
    function point(event) {
      const tip = nodeWith("tip", event);
      if ((tip && tip.id + tip.key) === (ui.tip && ui.tip.id + ui.tip.key)) return;
      ui.tip = tip;
      paint();
    }
    wrap.addEventListener("mouseover", point);
    wrap.addEventListener("focusin", point);
    wrap.addEventListener("mouseleave", () => { if (ui.tip) { ui.tip = null; paint(); } });
    new ResizeObserver(() => {
      const width = wrap.clientWidth;
      if (!width || width === ui.width) return;
      ui.width = width;
      paint();
    }).observe(wrap);
    paint();
    return Object.freeze({ update(next) { payload = next; ui.version++; paint(); } });
  }
`;

/** Code du cadre : l'arbre recopié de `viewTree`, puis son rendu ; définit `createView(cible, { view, data })`. */
export const VIEW_RUNTIME = "const viewTreeOf = " + viewTree.toString() + ";\n" + renderer;

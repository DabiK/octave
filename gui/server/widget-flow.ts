// Schémas de flux des widgets : la spec de flow-explainer (nodes, edges, steps), dessinée en SVG plat aux couleurs de l'app.
// Le placement est une fonction pure, testée dans Node puis recopiée telle quelle dans le cadre (Function.prototype.toString).
// Ce qui sert à la vue isométrique est accepté puis ignoré : `at`, `icon`, `spread`, `actions`.

export interface FlowBox { x: number; y: number; w: number; h: number; layer: number }
export interface FlowPath { id: string; from: string; to: string; d: string; lx: number; ly: number; label: string }
export interface FlowLayout { nodes: Record<string, FlowBox>; edges: FlowPath[]; box: { x: number; y: number; w: number; h: number } }

/** Placement en couches : chaque bloc après ses prédécesseurs, dans l'ordre d'écriture, liens en courbes. */
export function flowLayout(spec: unknown): FlowLayout {
  type Fields = Record<string, unknown>;
  const fields = (value: unknown): Fields => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
  const text = (value: unknown): string => typeof value === "string" ? value : "";
  const root = fields(spec), down = root.direction === "TB";
  const nodes: { id: string; label: string; sub: string }[] = [];
  const known = new Set<string>();
  for (const raw of Array.isArray(root.nodes) ? root.nodes : []) {
    const node = fields(raw), id = text(node.id);
    if (!id || known.has(id)) continue;
    known.add(id);
    nodes.push({ id, label: text(node.label) || id, sub: text(node.sub) });
  }
  const edges: { id: string; from: string; to: string; label: string }[] = [];
  for (const raw of Array.isArray(root.edges) ? root.edges : []) {
    const edge = fields(raw), from = text(edge.from), to = text(edge.to);
    if (!known.has(from) || !known.has(to) || from === to) continue;
    edges.push({ id: text(edge.id) || from + "->" + to, from, to, label: text(edge.label) });
  }
  const size: Record<string, { w: number; h: number }> = {};
  for (const node of nodes) {
    const w = Math.min(240, Math.max(108, Math.ceil(Math.max(node.label.length * 7.3, node.sub.length * 6.1)) + 34));
    size[node.id] = { w, h: node.sub ? 54 : 40 };
  }
  // Liens retour : ceux qui referment un cycle dans un parcours en profondeur, dans l'ordre d'écriture.
  const next: Record<string, string[]> = {};
  for (const node of nodes) next[node.id] = [];
  for (const edge of edges) next[edge.from]!.push(edge.to);
  const mark: Record<string, number> = {}, back = new Set<string>();
  const visit = (id: string): void => {
    mark[id] = 1;
    for (const to of next[id]!) {
      if (mark[to] === 1) back.add(id + "\n" + to);
      else if (!mark[to]) visit(to);
    }
    mark[id] = 2;
  };
  for (const node of nodes) if (!mark[node.id]) visit(node.id);
  const forward = edges.filter(edge => !back.has(edge.from + "\n" + edge.to));
  const layer: Record<string, number> = {};
  for (const node of nodes) layer[node.id] = 0;
  for (let round = 0; round < nodes.length; round++) {
    let changed = false;
    for (const edge of forward) if (layer[edge.to]! < layer[edge.from]! + 1) { layer[edge.to] = layer[edge.from]! + 1; changed = true; }
    if (!changed) break;
  }
  const layers: string[][] = [];
  for (const node of nodes) (layers[layer[node.id]!] ??= []).push(node.id);
  for (let i = 0; i < layers.length; i++) layers[i] ??= [];
  // Deux passes de barycentre : un bloc se range près de ses voisins de la couche d'avant, puis d'après.
  const rank: Record<string, number> = {};
  const rerank = (): void => { for (const row of layers) row.forEach((id, i) => { rank[id] = i; }); };
  rerank();
  const order = (row: string[], neighbours: (id: string) => string[]): void => {
    const weight = new Map(row.map(id => {
      const near = neighbours(id).filter(other => rank[other] !== undefined);
      return [id, near.length ? near.reduce((sum, other) => sum + rank[other]!, 0) / near.length : rank[id]!] as const;
    }));
    row.sort((a, b) => weight.get(a)! - weight.get(b)! || rank[a]! - rank[b]!);
  };
  for (let sweep = 0; sweep < 2; sweep++) {
    for (let i = 1; i < layers.length; i++) { order(layers[i]!, id => forward.filter(e => e.to === id && layer[e.from] === i - 1).map(e => e.from)); rerank(); }
    for (let i = layers.length - 2; i >= 0; i--) { order(layers[i]!, id => forward.filter(e => e.from === id && layer[e.to] === i + 1).map(e => e.to)); rerank(); }
  }
  // Coordonnées : couches le long du flux, blocs centrés en travers.
  const boxes: Record<string, FlowBox> = {};
  const across = (id: string) => down ? size[id]!.w : size[id]!.h, along = (id: string) => down ? size[id]!.h : size[id]!.w;
  const spanOf = (row: string[]) => row.reduce((sum, id) => sum + across(id), 0) + Math.max(0, row.length - 1) * (down ? 28 : 22);
  const widest = Math.max(0, ...layers.map(spanOf));
  let cursor = 0;
  layers.forEach((row, i) => {
    const thick = Math.max(0, ...row.map(along));
    let offset = (widest - spanOf(row)) / 2;
    for (const id of row) {
      const { w, h } = size[id]!;
      boxes[id] = down ? { x: offset, y: cursor + (thick - h) / 2, w, h, layer: i } : { x: cursor + (thick - w) / 2, y: offset, w, h, layer: i };
      offset += across(id) + (down ? 28 : 22);
    }
    const labels = edges.filter(e => layer[e.from] === i && layer[e.to] === i + 1).map(e => e.label.length);
    cursor += thick + (down ? 52 : 44 + Math.min(130, Math.max(0, ...labels) * 6));
  });
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x: number, y: number) => { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); };
  for (const id in boxes) { const b = boxes[id]!; grow(b.x, b.y); grow(b.x + b.w, b.y + b.h); }
  const paths = edges.map(edge => {
    const a = boxes[edge.from]!, b = boxes[edge.to]!;
    const same = a.layer === b.layer, ahead = b.layer > a.layer;
    let p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number];
    if (ahead) {
      p0 = down ? [a.x + a.w / 2, a.y + a.h] : [a.x + a.w, a.y + a.h / 2];
      p3 = down ? [b.x + b.w / 2, b.y] : [b.x, b.y + b.h / 2];
      const half = down ? (p3[1] - p0[1]) / 2 : (p3[0] - p0[0]) / 2;
      p1 = down ? [p0[0], p0[1] + half] : [p0[0] + half, p0[1]];
      p2 = down ? [p3[0], p3[1] - half] : [p3[0] - half, p3[1]];
    } else {
      // Même couche ou retour : la courbe contourne par le côté (LR : dessous ; TB : droite) tous les blocs des couches
      // qu'elle traverse ; une courbe de Bézier n'atteint que les trois quarts de ses points de contrôle, d'où le facteur 4/3.
      const sideways = down ? !same : same;
      const lo = Math.min(a.layer, b.layer), hi = Math.max(a.layer, b.layer);
      const crossed = Object.values(boxes).filter(box => box.layer >= lo && box.layer <= hi);
      if (sideways) {
        p0 = [a.x + a.w, a.y + a.h / 2]; p3 = [b.x + b.w, b.y + b.h / 2];
        const clear = Math.max(...crossed.map(box => box.x + box.w)) + 22;
        const edgeX = Math.max(p0[0], p3[0]) + (clear - Math.max(p0[0], p3[0])) * 4 / 3;
        p1 = [edgeX, p0[1]]; p2 = [edgeX, p3[1]];
      } else {
        p0 = [a.x + a.w / 2, a.y + a.h]; p3 = [b.x + b.w / 2, b.y + b.h];
        const clear = Math.max(...crossed.map(box => box.y + box.h)) + 22;
        const edgeY = Math.max(p0[1], p3[1]) + (clear - Math.max(p0[1], p3[1])) * 4 / 3;
        p1 = [p0[0], edgeY]; p2 = [p3[0], edgeY];
      }
    }
    const lx = (p0[0] + 3 * p1[0] + 3 * p2[0] + p3[0]) / 8, ly = (p0[1] + 3 * p1[1] + 3 * p2[1] + p3[1]) / 8;
    grow(lx, ly);
    if (!ahead) grow(lx, ly + 6);
    if (edge.label && down) { grow(lx + 4, ly - 8); grow(lx + 14 + edge.label.length * 6.2, ly + 10); }
    else if (edge.label) { grow(lx - edge.label.length * 3.3 - 6, ly + 4); grow(lx + edge.label.length * 3.3 + 6, ly + 20); }
    const r = (value: number) => Math.round(value * 10) / 10;
    const d = "M" + r(p0[0]) + " " + r(p0[1]) + " C" + r(p1[0]) + " " + r(p1[1]) + " " + r(p2[0]) + " " + r(p2[1]) + " " + r(p3[0]) + " " + r(p3[1]);
    return { id: edge.id, from: edge.from, to: edge.to, d, lx: r(lx), ly: r(ly), label: edge.label };
  });
  if (minX === Infinity) { minX = 0; minY = 0; maxX = 0; maxY = 0; }
  const pad = 14;
  return { nodes: boxes, edges: paths, box: { x: minX - pad, y: minY - pad, w: maxX - minX + 2 * pad, h: maxY - minY + 2 * pad } };
}

/** Direction effective : `TB` demandé, ou `LR` qui ne tiendrait pas dans `width` sans réduire son texte de plus d'un cinquième. */
export function flowDirection(spec: unknown, width: number): "LR" | "TB" {
  const fields = spec !== null && typeof spec === "object" && !Array.isArray(spec) ? spec as Record<string, unknown> : {};
  if (fields.direction === "TB") return "TB";
  return flowLayout(fields).box.w * 0.82 > width ? "TB" : "LR";
}

/** Étape qu'une donnée demande : une donnée qui répète la dernière demande (même `stepRev`, ou même `step` sans lui)
 * n'en est pas une nouvelle, et ne ramène pas la personne qui a navigué. */
export function flowStepRequest(next: Record<string, unknown>, applied: string | null, count: number): { key: string | null; goTo: number | null } {
  const step = next.step;
  if (step === undefined || step === null) return { key: null, goTo: null };
  const key = next.stepRev !== undefined ? "r" + String(next.stepRev) : "s" + String(step);
  return { key, goTo: key === applied ? null : Math.max(1, Math.min(count, Math.round(Number(step) || 1))) };
}

/** Styles du kit, sur les variables de thème que la page transmet au cadre. */
export const KIT_CSS = `
  :root { --o-surface: var(--panel); --o-orange: #E39A62; --o-blue: #7FA8E6; --o-green: var(--green); --o-violet: #AA96E6;
    --o-red: var(--red); --o-teal: #5FC2BC; --o-yellow: #DDBE5C; --o-slate: #9C9F99; }
  :root[data-theme="light"] { --o-orange: #B4601F; --o-blue: #2F64B4; --o-violet: #6A4FBF; --o-teal: #1D7E78; --o-yellow: #8C700F; --o-slate: #63675F; }
  button, .o-btn { font: inherit; font-size: 13px; line-height: 1.4; color: var(--text); background: var(--raised); border: 1px solid var(--line-strong);
    border-radius: 6px; padding: 3px 10px; cursor: pointer; }
  button:hover:not(:disabled), .o-btn:hover { border-color: var(--muted); }
  button:disabled { opacity: .4; cursor: default; }
  button:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
  .o-card { background: var(--raised); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  .o-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .o-stack { display: grid; gap: 8px; }
  .o-muted { color: var(--muted); } .o-faint { color: var(--faint); }
  .o-tag { display: inline-flex; align-items: center; gap: 5px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 999px; font-size: 12px; color: var(--muted); }
  .o-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--faint); flex: none; }
  .o-dot.ok { background: var(--green); } .o-dot.err { background: var(--red); } .o-dot.run { background: var(--amber); animation: o-pulse 1.2s ease-in-out infinite; }
  .o-bar { height: 6px; border-radius: 3px; background: var(--line); overflow: hidden; }
  .o-bar > i { display: block; height: 100%; width: calc(var(--v, 0) * 100%); background: var(--green); transition: width .3s ease; }
  .o-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .o-table th { text-align: left; font-weight: 500; color: var(--muted); }
  .o-table th, .o-table td { padding: 5px 8px; border-bottom: 1px solid var(--line); }
  @keyframes o-pulse { 50% { opacity: .35; } }
  .o-flow { display: grid; gap: 10px; }
  .o-flow [hidden] { display: none !important; }
  .o-flow-svg { display: block; width: 100%; overflow: visible; user-select: none; }
  .o-node { transition: opacity .35s ease; }
  .o-node.is-off, .o-edge.is-off, .o-edge-label.is-off { opacity: 0; pointer-events: none; }
  .o-node[data-detail] { cursor: pointer; }
  .o-node-box { fill: var(--raised); stroke: var(--line-strong); stroke-width: 1; transition: stroke .25s ease; }
  .o-node-accent { fill: var(--c); }
  .o-node-halo { fill: none; stroke: var(--c); stroke-width: 1.5; opacity: 0; transition: opacity .25s ease; }
  .o-kind-agent .o-node-halo { opacity: .3; stroke-dasharray: 3 3; }
  .o-node.is-hl .o-node-box { stroke: var(--c); } .o-node.is-hl .o-node-halo { opacity: .45; stroke-dasharray: none; }
  .o-node-label { fill: var(--text); font: 600 13px var(--sans); }
  .o-node-sub { fill: var(--muted); font: 11.5px var(--sans); }
  .o-node-glyph { fill: none; stroke: var(--c); stroke-width: 1.2; opacity: .75; }
  .o-node-status { display: none; stroke: var(--o-surface); stroke-width: 2; }
  .o-node[data-status] .o-node-status { display: block; }
  .o-node[data-status="running"] .o-node-status { fill: var(--amber); animation: o-pulse 1.2s ease-in-out infinite; }
  .o-node[data-status="done"] .o-node-status { fill: var(--green); }
  .o-node[data-status="error"] .o-node-status { fill: var(--red); }
  .o-node[data-status="running"] .o-node-box { stroke: var(--amber); }
  .o-node[data-status="error"] .o-node-box { stroke: var(--red); }
  .o-edge { fill: none; stroke: var(--line-strong); stroke-width: 1.4; transition: opacity .35s ease, stroke .25s ease; }
  .o-edge.is-hl { stroke: var(--muted); stroke-width: 1.8; }
  .o-arrow { fill: var(--line-strong); } .o-arrow.is-hl { fill: var(--muted); }
  .o-edge-label { fill: var(--muted); font: 11px var(--sans); paint-order: stroke; stroke: var(--o-surface); stroke-width: 4px; stroke-linejoin: round; transition: opacity .35s ease; }
  .o-packet circle { fill: var(--c); stroke: var(--o-surface); stroke-width: 1.5; }
  .o-packet text { fill: var(--text); font: 600 11px var(--sans); paint-order: stroke; stroke: var(--o-surface); stroke-width: 4px; stroke-linejoin: round; }
  .o-flow-panel { display: grid; gap: 4px; padding-top: 10px; border-top: 1px solid var(--line); }
  .o-flow-head { display: flex; align-items: center; gap: 6px; }
  .o-flow-count { margin-right: auto; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .o-flow-head button { padding: 1px 9px; }
  .o-flow-title { font-weight: 600; }
  .o-flow-text p, .o-flow-text ul { margin: 0 0 6px; } .o-flow-text ul { padding-left: 18px; }
  .o-flow-text code { padding: 0 4px; border-radius: 4px; background: var(--raised); }
  @media (prefers-reduced-motion: reduce) { .o-node, .o-edge, .o-edge-label { transition: none; } .o-dot.run, .o-node-status { animation: none !important; } }
`;

// Rendu dans le cadre. Ni accent grave ni `${` ici : ce texte vit dans un String.raw.
const renderer = String.raw`
  const FLOW_COLORS = ["orange", "blue", "green", "violet", "red", "teal", "yellow", "slate"];
  const KIND_COLORS = { client: "blue", service: "violet", block: "slate", store: "teal", queue: "orange", cache: "yellow",
    agent: "violet", tool: "orange", person: "slate", document: "slate", gate: "red", slab: "slate" };
  const SVG_NS = "http://www.w3.org/2000/svg";
  let flowCount = 0;
  function svgNode(name, attrs, parent) {
    const node = document.createElementNS(SVG_NS, name);
    for (const key in attrs) node.setAttribute(key, String(attrs[key]));
    if (parent) parent.append(node);
    return node;
  }
  function htmlNode(tag, cls, parent) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (parent) parent.append(node);
    return node;
  }
  function markdown(source) {
    const escape = s => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const inline = s => escape(s).replace(/\x60([^\x60]+)\x60/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    return String(source || "").split(/\n\s*\n/).map(block => {
      const lines = block.split("\n").filter(line => line.trim());
      if (!lines.length) return "";
      if (lines.every(line => /^\s*[-*] /.test(line))) return "<ul>" + lines.map(line => "<li>" + inline(line.replace(/^\s*[-*] /, "")) + "</li>").join("") + "</ul>";
      return "<p>" + lines.map(inline).join("<br>") + "</p>";
    }).join("");
  }
  function list(value) { return Array.isArray(value) ? value.filter(item => typeof item === "string") : []; }
  function createFlow(target, initial) {
    const host = typeof target === "string" ? document.querySelector(target) : target;
    if (!host || !host.append) throw new Error("octave.flow : élément cible introuvable.");
    const uid = "f" + (++flowCount);
    const wrap = htmlNode("div", "o-flow");
    host.replaceChildren(wrap);
    const svg = svgNode("svg", { class: "o-flow-svg", role: "img" }, wrap);
    const panel = htmlNode("div", "o-flow-panel", wrap);
    const head = htmlNode("div", "o-flow-head", panel);
    const count = htmlNode("span", "o-flow-count", head);
    const back = htmlNode("button", "", head), forth = htmlNode("button", "", head);
    back.textContent = "‹"; forth.textContent = "›";
    back.setAttribute("aria-label", "Étape précédente"); forth.setAttribute("aria-label", "Étape suivante");
    const title = htmlNode("div", "o-flow-title", panel), body = htmlNode("div", "o-flow-text", panel);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let spec = {}, layout = null, steps = [], index = 0, detail = null, shape = "", view = null, packets = [], frame = 0, cameraFrame = 0, packetLayer = null, vertical = false;
    // Dernière étape demandée : une donnée qui la répète (marque d'état, nouvelle spec) ne ramène pas la personne en arrière.
    let appliedStep = null;
    const statuses = new Map(), nodeEls = new Map(), edgeEls = new Map(), edgeOf = new Map();
    const nodesById = new Map();
    function colorOf(node) {
      const color = FLOW_COLORS.includes(node.color) ? node.color : (KIND_COLORS[node.kind] || "slate");
      return "var(--o-" + color + ")";
    }
    function build() {
      svg.replaceChildren();
      nodeEls.clear(); edgeEls.clear(); edgeOf.clear(); nodesById.clear();
      // La direction est une préférence : un flux en ligne trop large pour le widget passe de haut en bas
      // plutôt que de réduire son texte de plus d'un cinquième.
      vertical = flowDirectionOf(spec, availableWidth()) === "TB";
      layout = flowLayoutOf(vertical ? Object.assign({}, spec, { direction: "TB" }) : spec);
      const defs = svgNode("defs", {}, svg);
      for (const variant of ["", "-hl"]) {
        const marker = svgNode("marker", { id: uid + "-arrow" + variant, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, defs);
        svgNode("path", { d: "M0 1 L10 5 L0 9 z", class: "o-arrow" + (variant ? " is-hl" : "") }, marker);
      }
      const edgeLayer = svgNode("g", {}, svg), nodeLayer = svgNode("g", {}, svg);
      packetLayer = svgNode("g", {}, svg);
      for (const raw of Array.isArray(spec.nodes) ? spec.nodes : []) if (raw && typeof raw.id === "string" && !nodesById.has(raw.id)) nodesById.set(raw.id, raw);
      const rawEdges = Array.isArray(spec.edges) ? spec.edges : [];
      for (const path of layout.edges) {
        const raw = rawEdges.find(edge => edge && (edge.id || edge.from + "->" + edge.to) === path.id) || {};
        const line = svgNode("path", { class: "o-edge", d: path.d, "marker-end": "url(#" + uid + "-arrow)" }, edgeLayer);
        if (raw.bidir) line.setAttribute("marker-start", "url(#" + uid + "-arrow)");
        let label = null;
        if (path.label) {
          label = svgNode("text", vertical ? { class: "o-edge-label", x: path.lx + 9, y: path.ly + 4, "text-anchor": "start" }
            : { class: "o-edge-label", x: path.lx, y: path.ly + 15, "text-anchor": "middle" }, edgeLayer);
          label.textContent = path.label;
        }
        edgeEls.set(path.id, { line, label, path, bidir: !!raw.bidir });
        edgeOf.set(path.from + "\n" + path.to, path.id);
      }
      for (const [id, box] of Object.entries(layout.nodes)) {
        const node = nodesById.get(id) || { id };
        const kind = String(node.kind || "block");
        const g = svgNode("g", { class: "o-node o-kind-" + kind.replace(/[^a-z]/g, ""), transform: "translate(" + box.x + " " + box.y + ")" }, nodeLayer);
        g.style.setProperty("--c", colorOf(node));
        if (typeof node.detail === "string" && node.detail) {
          g.dataset.detail = "1";
          g.addEventListener("click", () => { detail = node; paintPanel(); });
        }
        const radius = kind === "person" ? box.h / 2 : 8;
        svgNode("rect", { class: "o-node-halo", x: -4, y: -4, width: box.w + 8, height: box.h + 8, rx: radius + 4 }, g);
        svgNode("rect", { class: "o-node-box", width: box.w, height: box.h, rx: radius }, g);
        if (kind !== "person") svgNode("rect", { class: "o-node-accent", x: 0, y: 9, width: 3, height: box.h - 18, rx: 1.5 }, g);
        const gx = box.w - 20, gy = 8;
        if (kind === "store") svgNode("path", { class: "o-node-glyph", d: "M" + gx + " " + (gy + 2) + " a6 2.2 0 1 0 12 0 a6 2.2 0 1 0 -12 0 v7 a6 2.2 0 0 0 12 0 v-7" }, g);
        else if (kind === "queue") svgNode("path", { class: "o-node-glyph", d: "M" + gx + " " + gy + " v10 M" + (gx + 4) + " " + gy + " v10 M" + (gx + 8) + " " + gy + " v10" }, g);
        else if (kind === "document") svgNode("path", { class: "o-node-glyph", d: "M" + (gx + 2) + " " + gy + " h6 l4 4 v8 h-10 z" }, g);
        else if (kind === "gate") svgNode("path", { class: "o-node-glyph", d: "M" + gx + " " + (gy + 11) + " v-8 l6 -3 l6 3 v8" }, g);
        else if (kind === "cache") svgNode("path", { class: "o-node-glyph", d: "M" + (gx + 7) + " " + gy + " l-4 6 h5 l-3 6" }, g);
        const centered = kind === "person";
        const label = svgNode("text", { class: "o-node-label", x: centered ? box.w / 2 : 14, y: node.sub ? 23 : box.h / 2 + 4.5, "text-anchor": centered ? "middle" : "start" }, g);
        label.textContent = String(node.label || id);
        if (node.sub) {
          const sub = svgNode("text", { class: "o-node-sub", x: centered ? box.w / 2 : 14, y: 40, "text-anchor": centered ? "middle" : "start" }, g);
          sub.textContent = String(node.sub);
        }
        svgNode("circle", { class: "o-node-status", cx: box.w, cy: 0, r: 4.5 }, g);
        const element = { g, box };
        nodeEls.set(id, element);
      }
      svg.setAttribute("aria-label", String(spec.title || "Schéma"));
    }
    function visibleAt(n) {
      const ids = [...nodeEls.keys(), ...edgeEls.keys()];
      if (!steps.length) return new Set(ids);
      const visible = new Set();
      for (let i = 0; i <= n && i < steps.length; i++) {
        const step = steps[i] || {};
        for (const id of list(step.hide)) visible.delete(id);
        if (step.show === "all") ids.forEach(id => visible.add(id));
        else for (const id of list(step.show)) visible.add(id);
      }
      return visible;
    }
    function paint(instant) {
      const step = steps[index] || {};
      const visible = visibleAt(index);
      const on = id => {
        const edge = edgeEls.get(id);
        return visible.has(id) && (!edge || (visible.has(edge.path.from) && visible.has(edge.path.to)));
      };
      const lit = new Set(list(step.highlight));
      for (const [id, element] of nodeEls) {
        element.g.classList.toggle("is-off", !on(id));
        element.g.classList.toggle("is-hl", lit.has(id));
      }
      paintStatus();
      for (const [id, edge] of edgeEls) {
        const shown = on(id), hl = lit.has(id);
        edge.line.classList.toggle("is-off", !shown);
        edge.line.classList.toggle("is-hl", hl);
        const arrow = "url(#" + uid + "-arrow" + (hl ? "-hl" : "") + ")";
        edge.line.setAttribute("marker-end", arrow);
        if (edge.bidir) edge.line.setAttribute("marker-start", arrow);
        if (edge.label) edge.label.classList.toggle("is-off", !shown);
      }
      const focus = Array.isArray(step.focus) ? list(step.focus).filter(id => nodeEls.has(id)) : [];
      const framed = focus.length ? focus : [...nodeEls.keys()].filter(on);
      camera(framed, instant);
      startPackets(Array.isArray(step.flows) ? step.flows : [], on);
      paintPanel();
    }
    function paintStatus() {
      for (const [id, element] of nodeEls) {
        const state = statuses.get(id);
        if (state) element.g.dataset.status = state; else delete element.g.dataset.status;
      }
    }
    function camera(ids, instant) {
      const all = layout.box;
      let box = all;
      if (ids.length && steps.length) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const id of ids) { const b = nodeEls.get(id).box; x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
        const pad = 30;
        box = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
        const minW = all.w / 2.2, minH = all.h / 2.2;
        if (box.w < minW) { box.x -= (minW - box.w) / 2; box.w = minW; }
        if (box.h < minH) { box.y -= (minH - box.h) / 2; box.h = minH; }
      }
      const ratio = svg.clientWidth && svg.clientHeight ? svg.clientWidth / svg.clientHeight : all.w / all.h;
      if (box.w / box.h < ratio) { const w = box.h * ratio; box = { x: box.x - (w - box.w) / 2, y: box.y, w, h: box.h }; }
      else { const h = box.w / ratio; box = { x: box.x, y: box.y - (h - box.h) / 2, w: box.w, h }; }
      const set = b => { view = b; svg.setAttribute("viewBox", [b.x, b.y, b.w, b.h].map(v => Math.round(v * 10) / 10).join(" ")); };
      cancelAnimationFrame(cameraFrame);
      if (instant || reduced || !view) { set(box); return; }
      const from = view, start = performance.now();
      const tick = now => {
        const t = Math.min(1, (now - start) / 450), e = 1 - Math.pow(1 - t, 3);
        set({ x: from.x + (box.x - from.x) * e, y: from.y + (box.y - from.y) * e, w: from.w + (box.w - from.w) * e, h: from.h + (box.h - from.h) * e });
        if (t < 1) cameraFrame = requestAnimationFrame(tick);
      };
      cameraFrame = requestAnimationFrame(tick);
    }
    function availableWidth() { return wrap.clientWidth || host.clientWidth || 640; }
    function size() {
      if (!layout) return;
      if ((flowDirectionOf(spec, availableWidth()) === "TB") !== vertical) { build(); paint(true); }
      // Échelle naturelle, jamais agrandie au-delà de ×1,15 ; un peu de hauteur en plus quand les étapes cadrent une partie.
      const width = wrap.clientWidth || 640, scale = Math.min(1.15, width / layout.box.w);
      svg.style.height = Math.round(Math.max(steps.length > 1 ? 120 : 80, Math.min(440, layout.box.h * scale))) + "px";
    }
    function addPacket(raw, visibleCheck, once) {
      if (!raw || typeof raw.from !== "string" || typeof raw.to !== "string") return;
      if (!nodeEls.has(raw.from) || !nodeEls.has(raw.to)) return;
      if (visibleCheck && !(visibleCheck(raw.from) && visibleCheck(raw.to))) return;
      let id = edgeOf.get(raw.from + "\n" + raw.to), reverse = false;
      if (!id) { id = edgeOf.get(raw.to + "\n" + raw.from); reverse = !!id; }
      let path;
      if (id) path = edgeEls.get(id).line;
      else {
        const a = nodeEls.get(raw.from).box, b = nodeEls.get(raw.to).box;
        path = svgNode("path", { d: "M" + (a.x + a.w / 2) + " " + (a.y + a.h / 2) + " L" + (b.x + b.w / 2) + " " + (b.y + b.h / 2), fill: "none", stroke: "none" }, packetLayer);
      }
      const g = svgNode("g", { class: "o-packet" }, packetLayer);
      const node = nodesById.get(raw.from) || {};
      g.style.setProperty("--c", FLOW_COLORS.includes(raw.color) ? "var(--o-" + raw.color + ")" : colorOf(node));
      svgNode("circle", { r: 4.5 }, g);
      if (raw.label) { const text = svgNode("text", { y: -9, "text-anchor": "middle" }, g); text.textContent = String(raw.label).slice(0, 40); }
      const length = path.getTotalLength();
      packets.push({ g, path, length, reverse, loop: !once && raw.loop !== false, start: performance.now(), duration: Math.max(1100, length * 7), own: !id });
    }
    function startPackets(flows, check) {
      for (const packet of packets) { packet.g.remove(); if (packet.own) packet.path.remove(); }
      packets = [];
      for (const raw of flows) addPacket(raw, check, false);
      animate();
    }
    function animate() {
      cancelAnimationFrame(frame);
      if (!packets.length) return;
      const tick = now => {
        packets = packets.filter(packet => {
          let t = (now - packet.start) / packet.duration;
          if (!packet.loop && t >= 1) { packet.g.remove(); if (packet.own) packet.path.remove(); return false; }
          t = reduced ? 0.5 : t % 1;
          const point = packet.path.getPointAtLength(packet.length * (packet.reverse ? 1 - t : t));
          packet.g.setAttribute("transform", "translate(" + point.x + " " + point.y + ")");
          packet.g.style.opacity = String(reduced ? 1 : Math.min(1, t * 7, (1 - t) * 7));
          return true;
        });
        if (packets.length) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    }
    function paintPanel() {
      const many = steps.length > 1;
      head.hidden = !many && !detail;
      back.hidden = forth.hidden = !many;
      back.disabled = index === 0; forth.disabled = index >= steps.length - 1;
      if (detail) {
        count.textContent = "Détail";
        title.textContent = String(detail.label || detail.id);
        body.innerHTML = markdown(detail.detail);
        const close = htmlNode("button", "", body);
        close.textContent = steps.length ? "Revenir à l'étape" : "Fermer";
        close.addEventListener("click", () => { detail = null; paintPanel(); });
      } else {
        const step = steps[index] || {};
        count.textContent = steps.length ? "Étape " + (index + 1) + " / " + steps.length : "";
        title.textContent = String(step.title || "");
        body.innerHTML = markdown(step.text);
      }
      panel.hidden = !detail && !steps.length;
    }
    function goTo(n, instant) {
      if (!steps.length) return;
      const target = Math.max(0, Math.min(steps.length - 1, Math.round(Number(n) || 1) - 1));
      detail = null;
      index = target;
      paint(!!instant);
    }
    function update(next) {
      if (!next || typeof next !== "object") return;
      const nextShape = JSON.stringify([next.nodes, next.edges, next.steps, next.direction]);
      if (next.status && typeof next.status === "object") {
        statuses.clear();
        for (const [id, state] of Object.entries(next.status)) if (["running", "done", "error"].includes(state)) statuses.set(id, state);
      }
      const rebuilt = nextShape !== shape;
      if (rebuilt) {
        spec = next; shape = nextShape;
        steps = Array.isArray(spec.steps) ? spec.steps.filter(step => step && typeof step === "object") : [];
        index = Math.min(index, Math.max(0, steps.length - 1));
        build(); size();
      }
      const request = flowStepRequestOf(next, appliedStep, steps.length);
      appliedStep = request.key;
      if (request.goTo !== null) goTo(request.goTo, rebuilt && !view);
      else if (rebuilt) paint(!view);
      else paintStatus();
    }
    back.addEventListener("click", () => goTo(index));
    forth.addEventListener("click", () => goTo(index + 2));
    document.addEventListener("keydown", event => {
      if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
      if (event.key === "ArrowRight") goTo(index + 2);
      else if (event.key === "ArrowLeft") goTo(index);
    });
    new ResizeObserver(() => size()).observe(wrap);
    update(initial);
    return Object.freeze({
      get step() { return steps.length ? index + 1 : 0; },
      get steps() { return steps.length; },
      goTo(n) { goTo(n); },
      next() { goTo(index + 2); },
      prev() { goTo(index); },
      update,
      status(id, state) {
        if (["running", "done", "error"].includes(state)) statuses.set(String(id), state); else statuses.delete(String(id));
        paintStatus();
      },
      pulse(from, to, label, color) { addPacket({ from, to, label, color }, null, true); animate(); },
    });
  }
`;

/** Code du cadre : le placement recopié de `flowLayout`, puis le rendu ; définit `createFlow(cible, spec)`. */
export const FLOW_RUNTIME = "const flowLayoutOf = " + flowLayout.toString() + ";\n"
  + "const flowDirectionOf = " + flowDirection.toString().replace("flowLayout(", "flowLayoutOf(") + ";\n"
  + "const flowStepRequestOf = " + flowStepRequest.toString() + ";\n" + renderer;
